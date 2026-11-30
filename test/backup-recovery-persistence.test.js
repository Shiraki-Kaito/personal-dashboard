import test from "node:test";
import assert from "node:assert/strict";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { encryptBackup, decryptBackup } from "../public/backup-crypto.js";

// 試験専用RPC。公開Workerへ含めず、別々のSQLiteオブジェクトを復旧元・復旧先とする。
const fixtureSource = `
import {DurableObject} from 'cloudflare:workers';
import {createBackup,backupPlan,restoreBackup} from './src/backup.js';
const env={PROJECT_CONFIG:JSON.stringify({projects:[{project:'p',status_field:'s',due_field:'d',mode:'production'}]})};
export class RecoveryFixture extends DurableObject {
 seed(entries){return this.ctx.storage.put(Object.fromEntries(entries));}
 snapshot(){return createBackup(env,this.ctx.storage);}
 plan(backup){return backupPlan(env,this.ctx.storage,backup);}
 async restore(backup,checksum,fail=false){
  const storage=this.ctx.storage;
  const wrapped=fail?{transaction:fn=>storage.transaction(tx=>fn(new Proxy(tx,{get(target,name){
   if(name==='put')return async(...args)=>{await target.put(...args);throw Error('synthetic restore interruption');};
   const value=target[name];return typeof value==='function'?value.bind(target):value;
  }})))}:storage;
  try{return {result:await restoreBackup(env,wrapped,backup,checksum)};}catch{return {rejected:true};}
 }
 async state(){return [...await this.ctx.storage.list()];}
}
export default {fetch(){return new Response('synthetic recovery only');}};
`;

test("暗号化ファイルから別SQLiteへ復元し、途中失敗・二重復元・再起動を検証", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "dashboard-recovery-"));
  const bundle = await build({
    stdin: { contents: fixtureSource, resolveDir: process.cwd() },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    external: ["cloudflare:workers"],
  });
  let externalCalls = 0;
  const boot = () =>
    new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: bundle.outputFiles[0].text,
        compatibilityDate: "2026-11-10",
        durableObjects: {
          FIXTURE: { className: "RecoveryFixture", useSQLite: true },
        },
        resourcePersistencePath: path.join(directory, "sqlite"),
        outboundService: () => {
          externalCalls++;
          return new Response("blocked", { status: 503 });
        },
      }),
    );
  let app = boot();
  const stub = async (name) => {
    const namespace = await app.getDurableObjectNamespace("FIXTURE");
    return namespace.get(namespace.idFromName(name));
  };
  try {
    const candidateId = "b".repeat(64);
    const recordKey = "automation:registration:p:" + candidateId;
    const source = await stub("source");
    await source.seed([
      [
        "automation:config",
        {
          project: "p",
          accountIds: ["synthetic"],
          sourceIds: [],
          reporter: "",
          driveScope: null,
          enabled: true,
        },
      ],
      [
        recordKey,
        {
          project: "p",
          candidateId,
          operationId: "12345678-1234-1234-1234-123456789012",
          title: "架空の復旧試験",
          body: "架空の根拠",
          createdAt: 100,
          phase: "confirmed",
        },
      ],
      ["automation:connection", { token: "synthetic-not-for-export" }],
    ]);
    const sourceBefore = await source.state();
    const backup = await source.snapshot();
    const password = "synthetic-recovery-passphrase-only";
    const file = path.join(directory, "encrypted.json");
    await writeFile(
      file,
      JSON.stringify(await encryptBackup(JSON.stringify(backup), password)),
      { mode: 0o600 },
    );
    const encryptedText = await readFile(file, "utf8");
    assert.equal(encryptedText.includes("架空の復旧試験"), false);
    assert.equal(
      JSON.stringify(backup).includes("synthetic-not-for-export"),
      false,
    );
    await assert.rejects(
      decryptBackup(JSON.parse(encryptedText), "wrong-passphrase-for-test"),
    );
    const start = performance.now();
    const reopened = JSON.parse(
      await decryptBackup(JSON.parse(encryptedText), password),
    );
    let target = await stub("target");
    const plan = await target.plan(reopened);
    const checksum = plan.checksum;
    assert.equal(plan.entries, 2);
    assert.equal(
      (await target.restore(reopened, checksum, true)).rejected,
      true,
    );
    assert.deepEqual(await target.state(), [], "途中失敗では全件ロールバック");
    assert.equal(
      (await target.restore(reopened, "wrong-checksum")).rejected,
      true,
    );
    const attempts = await Promise.all([
      target.restore(reopened, checksum),
      target.restore(reopened, checksum),
    ]);
    assert.equal(attempts.filter((result) => result.result).length, 1);
    assert.equal(attempts.filter((result) => result.rejected).length, 1);
    assert.deepEqual(await source.state(), sourceBefore, "復旧元は変更しない");
    await app.dispose();
    app = boot();
    target = await stub("target");
    const restored = new Map(await target.state());
    assert.equal(restored.get("automation:config").enabled, false);
    assert.equal(restored.get(recordKey).phase, "unknown");
    assert.equal(restored.has("automation:connection"), false);
    assert.equal((await target.plan(reopened)).conflicts.length, 2);
    assert.equal(
      (await target.restore(reopened, checksum)).rejected,
      true,
    );
    assert.equal(externalCalls, 0);
    t.diagnostic(
      "架空2記録のファイル復号→SQLite復元→再起動確認(ms): " +
        Math.round(performance.now() - start) +
        "。実災害RTOではない。",
    );
  } finally {
    await app.dispose();
    // mkdtempで今回作成した試験専用ディレクトリだけを片付ける。
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith("dashboard-recovery-"));
    await rm(directory, { recursive: true, force: true });
  }
});
