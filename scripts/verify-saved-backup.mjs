// 実バックアップを外部通信のない独立SQLiteへ復元する。鍵は標準入力限定。
import "./check-runtime.mjs";
import { open, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { openScheduledBackup } from "../src/scheduled-backup.js";
const source = `
import {DurableObject} from 'cloudflare:workers';
import {backupPlan,restoreBackup} from './src/backup.js';
export class OfflineRecovery extends DurableObject {
 async restore(serialized){
  const backup=JSON.parse(serialized);
  if((await this.ctx.storage.list()).size)throw Error('Destination is not empty');
  const env={PROJECT_CONFIG:JSON.stringify({projects:backup.scope.projects})};
  if(backup.scope.drive){const [folderId,subfolders]=backup.scope.drive.split(':');env.DRIVE_CONFIG=JSON.stringify({folderId,includeSubfolders:subfolders==='true'});}
  // オフライン検証用の識別情報だけ。資格情報は作らず、実接続済みとは扱わない。
  await this.ctx.storage.put('agenda:accounts',(backup.agenda||[]).map(item=>item.account));
  const plan=await backupPlan(env,this.ctx.storage,backup);
  const result=await restoreBackup(env,this.ctx.storage,backup,plan.checksum);
  return JSON.stringify({restored:result.restored,driveFiles:plan.driveFiles,agendaMessages:plan.agendaMessages,agendaAccounts:plan.agendaAccounts,automationRecords:plan.automationRecords});
 }
 async fingerprint(){
  const entries=[...await this.ctx.storage.list()];
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(entries)));
  return JSON.stringify({count:entries.length,hash:[...new Uint8Array(bytes)].map(v=>v.toString(16).padStart(2,'0')).join('')});
 }
}
export default {fetch(){return new Response('Offline recovery only',{status:404});}};
`;
let app,
  stage = "input";
try {
  const [input, directory, ...extra] = process.argv.slice(2);
  if (!input || !directory || extra.length || process.stdin.isTTY)
    throw Error();
  let secret = "";
  for await (const chunk of process.stdin) {
    secret += chunk.toString("utf8");
    if (secret.length > 100) throw Error();
  }
  const handle = await open(input, "r");
  let encrypted;
  try {
    const buffer = Buffer.alloc(12 * 1024 * 1024 + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        total,
        buffer.length - total,
        null,
      );
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total >= buffer.length) throw Error();
    encrypted = buffer.subarray(0, total).toString("utf8");
  } finally {
    await handle.close();
  }
  const started = performance.now();
  stage = "decrypt";
  const backup = await openScheduledBackup(encrypted, secret.trim());
  secret = "";
  await mkdir(directory, { recursive: false, mode: 0o700 });
  stage = "build";
  const bundle = await build({
    stdin: { contents: source, resolveDir: process.cwd() },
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
          RECOVERY: { className: "OfflineRecovery", useSQLite: true },
        },
        resourcePersistencePath: path.join(directory, "sqlite"),
        outboundService: () => {
          externalCalls++;
          return new Response("Blocked", { status: 503 });
        },
      }),
    );
  const target = async () => {
    const ns = await app.getDurableObjectNamespace("RECOVERY");
    return ns.get(ns.idFromName("offline-restored-copy"));
  };
  stage = "boot";
  app = boot();
  let stub = await target();
  stage = "restore";
  const result = JSON.parse(await stub.restore(JSON.stringify(backup)));
  stage = "fingerprint";
  const before = JSON.parse(await stub.fingerprint());
  stage = "restart";
  await app.dispose();
  app = boot();
  stub = await target();
  stage = "compare";
  const after = JSON.parse(await stub.fingerprint());
  if (externalCalls !== 0) {
    stage = "external-call";
    throw Error();
  }
  if (before.count !== after.count) {
    stage = "count-mismatch";
    throw Error();
  }
  if (before.hash !== after.hash) {
    stage = "hash-mismatch";
    throw Error();
  }
  stage = "overwrite";
  let overwriteRejected = false;
  try {
    await stub.restore(JSON.stringify(backup));
  } catch {
    overwriteRejected = true;
  }
  if (!overwriteRejected) throw Error();
  const report = {
    ...result,
    backupCreatedAt: Number.isFinite(Date.parse(backup.createdAt))
      ? new Date(backup.createdAt).toISOString() : null,
    persistedEntries: after.count,
    restartVerified: true,
    overwriteRejected,
    externalCalls,
    elapsedMs: Math.round(performance.now() - started),
    checkedAt: new Date().toISOString(),
    limitation:
      "Offline data restore only; production reconnection and incident RTO are not verified",
  };
  await writeFile(
    path.join(directory, "verification.json"),
    JSON.stringify(report, null, 2),
    { flag: "wx", mode: 0o600 },
  );
  console.log(JSON.stringify(report));
} catch {
  console.error(
    "分離した復旧検証に失敗しました（" +
      stage +
      "）。形式・鍵・空の保存先・復元対象を確認してください。元データは変更していません。",
  );
  process.exitCode = 1;
} finally {
  if (app) await app.dispose();
}
