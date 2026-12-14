import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  runScheduledBackup as executeScheduledBackup,
  scheduledBackupView,
  sealScheduledBackup,
  openScheduledBackup,
  downloadSavedBackup,
} from "../src/scheduled-backup.js";
const runScheduledBackup = (env, storage, now, snapshot) =>
  executeScheduledBackup(
    env,
    storage,
    now,
    snapshot,
    async () => env.BACKUP_FIXTURE,
  );
const key = btoa("a".repeat(32));
test("保存枠は実一覧の件数を保存し、96件で警告・120件では新規保存しない", async () => {
  for (const count of [0, 95, 96, 119, 120]) {
    const f = fixture();
    for (let index = 0; index < count; index++) f.objects.set(`old-${index}`, "existing");
    await runScheduledBackup(f.env, f.storage, 1000000, snapshot);
    const view = await scheduledBackupView(f.env, f.storage, 1000000);
    assert.deepEqual(view.capacity, {
      checkedAt: 1000000, count, complete: true, remaining: 120 - count,
      warning: count >= 96,
    });
    assert.equal(f.writes(), count < 120 ? 1 : 0);
    for (let index = 0; index < count; index++) assert.equal(f.objects.get(`old-${index}`), "existing");
  }
});
test("未確認の保存枠は推測せず、一覧失敗でも前回の件数と確認時刻を保持する", async () => {
  const f = fixture();
  assert.equal((await scheduledBackupView(f.env, f.storage)).capacity, null);
  await runScheduledBackup(f.env, f.storage, 1000000, snapshot);
  const before = (await scheduledBackupView(f.env, f.storage)).capacity;
  f.bucket.list = async () => { throw Error("fixture offline"); };
  await runScheduledBackup(f.env, f.storage, 1000000 + 7 * 3600000, snapshot);
  const failed = await scheduledBackupView(f.env, f.storage);
  assert.deepEqual(failed.capacity, before);
  assert.ok(failed.error);
  assert.equal(f.writes(), 1);
});
test("一覧が途中なら残り枠を断定せず保存を止める", async () => {
  const f = fixture();
  f.bucket.list = async () => ({objects: [{key: "partial"}], truncated: true});
  await runScheduledBackup(f.env, f.storage, 1000000, snapshot);
  const view = await scheduledBackupView(f.env, f.storage);
  assert.equal(view.capacity.remaining, null);
  assert.equal(view.capacity.complete, false);
  assert.equal(view.capacity.warning, true);
  assert.ok(view.error);
  assert.equal(f.writes(), 0);
});
test("復号ツールは標準入力の鍵で復号し、既存出力を上書きしない", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dashboard-backup-cli-"));
  try {
    const value = {
      version: 3,
      ownerId: "fixture",
      scope: {},
      tasks: [],
      automation: { config: null, records: [] },
    };
    const input = path.join(directory, "encrypted.json"),
      output = path.join(directory, "restored.json");
    await writeFile(input, await sealScheduledBackup(value, key));
    const execute = (secret) =>
      spawnSync(
        process.execPath,
        ["scripts/open-scheduled-backup.mjs", input, output],
        { input: secret + "\n", encoding: "utf8" },
      );
    assert.notEqual(execute(btoa("b".repeat(32))).status, 0);
    const result = execute(key);
    assert.equal(result.status, 0);
    assert.equal((result.stdout + result.stderr).includes(key), false);
    assert.deepEqual(JSON.parse(await readFile(output, "utf8")), value);
    assert.notEqual(execute(key).status, 0);
  } finally {
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith("dashboard-backup-cli-"));
    await rm(directory, { recursive: true, force: true });
  }
});
const snapshot = async () => ({ version: 3, title: "架空の個人情報" });
function fixture() {
  const values = new Map(),
    objects = new Map();
  let writes = 0;
  const storage = {
    get: async (k) => structuredClone(values.get(k)),
    put: async (k, v) => values.set(k, structuredClone(v)),
  };
  const bucket = {
    scope: "fixture-drive",
    reserve: async () => crypto.randomUUID(),
    list: async () => ({
      objects: [...objects.keys()].map((key) => ({ key })),
      truncated: false,
    }),
    put: async (k, v) => {
      writes++;
      objects.set(k, v);
    },
    get: async (k) =>
      objects.has(k)
        ? { size: objects.get(k).length, text: async () => objects.get(k) }
        : null,
  };
  return {
    storage,
    bucket,
    objects,
    writes: () => writes,
    env: {
      AUTOMATIC_BACKUP_ENABLED: "true",
      BACKUP_FIXTURE: bucket,
      BACKUP_ENCRYPTION_KEY: key,
    },
  };
}
test("暗号化は復号可能で、毎回異なる暗号文・鍵違いと改変拒否", async () => {
  const first = await sealScheduledBackup(await snapshot(), key),
    second = await sealScheduledBackup(await snapshot(), key);
  assert.notEqual(first, second);
  assert.equal(first.includes("架空"), false);
  assert.deepEqual(await openScheduledBackup(first, key), await snapshot());
  await assert.rejects(openScheduledBackup(first, btoa("b".repeat(32))));
  const changed = JSON.parse(first);
  changed.ciphertext =
    (changed.ciphertext[0] === "A" ? "B" : "A") + changed.ciphertext.slice(1);
  await assert.rejects(openScheduledBackup(JSON.stringify(changed), key));
  await assert.rejects(sealScheduledBackup({}, "invalid"));
});
test("6時間ごとの保存・12時間の鮮度判定・無効/ロックダウン時の停止", async () => {
  const f = fixture(),
    now = 1000000;
  await runScheduledBackup(
    { ...f.env, AUTOMATIC_BACKUP_ENABLED: "false" },
    f.storage,
    now,
    snapshot,
  );
  await runScheduledBackup(
    { ...f.env, SECURITY_LOCKDOWN: "true" },
    f.storage,
    now,
    snapshot,
  );
  assert.equal(f.writes(), 0);
  await runScheduledBackup(f.env, f.storage, now, snapshot);
  await runScheduledBackup(f.env, f.storage, now + 5 * 3600000, snapshot);
  assert.equal(f.writes(), 1);
  assert.equal(
    (await scheduledBackupView(f.env, f.storage, now + 12 * 3600000)).stale,
    true,
  );
  await runScheduledBackup(f.env, f.storage, now + 6 * 3600000, snapshot);
  assert.equal(f.writes(), 2);
  const view = await scheduledBackupView(f.env, f.storage, now + 6 * 3600000);
  assert.equal(view.error, null);
  assert.equal(view.stale, false);
  assert.equal(JSON.stringify(view).includes(key), false);
});
test("保存成功後の応答喪失は読戻しで回収し、取得失敗後も同じコピーを照合する", async () => {
  const f = fixture(),
    now = 1000000;
  const put = f.bucket.put;
  f.bucket.put = async (...args) => {
    await put(...args);
    throw Error("response lost");
  };
  const get = f.bucket.get;
  f.bucket.get = async () => {
    throw Error("read failed");
  };
  await runScheduledBackup(f.env, f.storage, now, snapshot);
  assert.equal(
    (await scheduledBackupView(f.env, f.storage, now)).pending,
    true,
  );
  f.bucket.get = get;
  await runScheduledBackup(f.env, f.storage, now + 3600000, snapshot);
  assert.equal(f.writes(), 1);
  assert.equal(
    (await scheduledBackupView(f.env, f.storage, now + 3600000)).lastSuccess,
    now,
  );
});
test("保存失敗・不一致・上限で成功を記録せず、既存コピーを消さない", async () => {
  for (const mode of ["missing", "mismatch", "limit"]) {
    const f = fixture();
    if (mode === "missing")
      f.bucket.put = async () => {
        throw Error("private-error");
      };
    if (mode === "mismatch")
      f.bucket.get = async () => ({ size: 2, text: async () => "{}" });
    if (mode === "limit")
      f.bucket.list = async () => ({
        objects: Array(120).fill({}),
        truncated: false,
      });
    await runScheduledBackup(f.env, f.storage, 1000000, snapshot);
    const view = await scheduledBackupView(f.env, f.storage, 1000000);
    assert.equal(view.lastSuccess, null);
    assert.ok(view.error);
    assert.equal(JSON.stringify(view).includes("private-error"), false);
    if (mode === "missing") {
      await runScheduledBackup(f.env, f.storage, 4600000, snapshot);
      assert.equal(f.objects.size, 0);
    }
  }
});

test("手動保存はCronを有効にせず、二重操作を抑制し、暗号文の再取得を照合する", async () => {
  const f = fixture(),
    env = { ...f.env, AUTOMATIC_BACKUP_ENABLED: "false" },
    now = 1000000;
  const destination = async () => f.bucket;
  const save = (time) =>
    executeScheduledBackup(env, f.storage, time, snapshot, destination, true);
  await save(now);
  await save(now + 1);
  assert.equal(f.writes(), 1);
  assert.equal((await scheduledBackupView(env, f.storage, now)).enabled, false);
  const ciphertext = await downloadSavedBackup(env, f.storage, destination);
  assert.deepEqual(
    await openScheduledBackup(ciphertext, key),
    await snapshot(),
  );
  await assert.rejects(
    downloadSavedBackup(
      { ...env, SECURITY_LOCKDOWN: "true" },
      f.storage,
      destination,
    ),
  );
  const get = f.bucket.get;
  f.bucket.get = async () => ({ size: 2, text: async () => "{}" });
  await assert.rejects(downloadSavedBackup(env, f.storage, destination));
  f.bucket.get = get;
  f.bucket.scope = "another-folder";
  await assert.rejects(downloadSavedBackup(env, f.storage, destination));
  await executeScheduledBackup(
    { ...env, SECURITY_LOCKDOWN: "true" },
    f.storage,
    now + 60_000,
    snapshot,
    destination,
    true,
  );
  assert.equal(f.writes(), 1);
});

test("独立した復旧CLIは実際にSQLiteへ保存し再起動で照合する", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dashboard-offline-"));
  try {
    const value = {
      version: 3,
      ownerId: "U_kgDODg51tg",
      scope: { projects: [], drive: null },
      tasks: [],
      drive: null,
      agenda: [],
      automation: { config: null, records: [] },
    };
    const input = path.join(directory, "encrypted.json");
    await writeFile(input, await sealScheduledBackup(value, key));
    const result = spawnSync(
      process.execPath,
      [
        "scripts/verify-saved-backup.mjs",
        input,
        path.join(directory, "restored"),
      ],
      { input: key + "\n", encoding: "utf8", timeout: 60_000 },
    );
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.restartVerified, true);
    assert.equal(report.externalCalls, 0);
    assert.equal(report.overwriteRejected, true);
    assert.equal(report.applicationBootVerified, true);
    assert.equal(report.sourceFilesUnchanged, true);
    assert.equal(report.unauthenticatedApisDenied.length, 6);
    assert.deepEqual(report.safety, {automationDisabled:true,registrationResultsUnknown:true,credentialsAbsent:true});
    assert.equal((result.stdout + result.stderr).includes(key), false);
  } finally {
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith("dashboard-offline-"));
    await rm(directory, { recursive: true, force: true });
  }
});

test("初回の前倒しは実Cronだけで一度消費し、以後6時間間隔へ戻る", async () => {
  const f = fixture(),
    now = 1000000;
  const env = {
    ...f.env,
    BACKUP_CRON_PROBE_ID: "11111111-1111-4111-8111-111111111111",
  };
  await executeScheduledBackup(
    env,
    f.storage,
    now,
    snapshot,
    async () => f.bucket,
    true,
  );
  assert.equal(await f.storage.get("security:backupCronProbe"), undefined);
  for (const config of [
    { ...env, AUTOMATIC_BACKUP_ENABLED: "false" },
    { ...env, SECURITY_LOCKDOWN: "true" },
  ])
    await runScheduledBackup(config, f.storage, now + 60_000, snapshot);
  assert.equal(await f.storage.get("security:backupCronProbe"), undefined);
  await runScheduledBackup(env, f.storage, now + 60_000, snapshot);
  assert.equal(f.writes(), 2);
  assert.equal(
    (await scheduledBackupView(env, f.storage)).lastSuccessTrigger,
    "cron-verification",
  );
  await runScheduledBackup({ ...env }, f.storage, now + 3600000, snapshot);
  assert.equal(f.writes(), 2, "同じ検証指定の再デプロイでも再実行しない");
  await runScheduledBackup(
    env,
    f.storage,
    now + 60_000 + 6 * 3600000,
    snapshot,
  );
  assert.equal(f.writes(), 3);
  assert.equal(
    (await scheduledBackupView(env, f.storage)).lastSuccessTrigger,
    "cron",
  );
});

test("前倒しの応答喪失でも無条件に新しいコピーを作らない", async () => {
  const f = fixture(),
    env = {
      ...f.env,
      BACKUP_CRON_PROBE_ID: "11111111-1111-4111-8111-111111111111",
    },
    now = 1000000;
  const get = f.bucket.get;
  f.bucket.get = async () => {
    throw Error("read failed");
  };
  await runScheduledBackup(env, f.storage, now, snapshot);
  assert.equal(f.writes(), 1);
  assert.ok(await f.storage.get("security:backupCronProbe"));
  f.bucket.get = get;
  await runScheduledBackup(env, f.storage, now + 3600000, snapshot);
  assert.equal(f.writes(), 1);
  assert.equal((await scheduledBackupView(env, f.storage)).lastSuccess, now);
});

test("Cron処理の秒単位の揺れで6時間後の保存を7時間後へ繰り越さない", async () => {
  const f = fixture(),
    hour = 3600000,
    first = 3 * hour + 23000;
  await runScheduledBackup(f.env, f.storage, first, snapshot);
  await runScheduledBackup(f.env, f.storage, 8 * hour + 10000, snapshot);
  assert.equal(f.writes(), 1);
  assert.equal(
    (await scheduledBackupView(f.env, f.storage)).nextSaveAt,
    9 * hour,
  );
  await runScheduledBackup(f.env, f.storage, 9 * hour + 10000, snapshot);
  assert.equal(f.writes(), 2);
  assert.equal(
    (await scheduledBackupView(f.env, f.storage)).lastSuccess,
    9 * hour + 10000,
    "RPOは実際の取得時刻を保持",
  );
});

test('新版の自動保存は下書き・報告件数を照合後に記録し、容量超過では前回成功を保持する',async()=>{
 const f=fixture(),now=1000000;
 const content={version:4,documents:{noteDrafts:{records:[{text:'架空下書き'}]},progressReports:{records:[{status:'draft'},{status:'final'}]}}};
 await runScheduledBackup(f.env,f.storage,now,async()=>content);
 const first=await scheduledBackupView(f.env,f.storage,now);
 assert.deepEqual(first.documentCoverage,{version:4,noteDrafts:1,progressReports:2});
 assert.deepEqual(await openScheduledBackup([...f.objects.values()][0],key),content);
 await runScheduledBackup(f.env,f.storage,now+6*3600000,async()=>({...content,oversize:'x'.repeat(8*1024*1024)}));
 const failed=await scheduledBackupView(f.env,f.storage,now+6*3600000);
 assert.ok(failed.error);assert.equal(failed.lastSuccess,first.lastSuccess);assert.deepEqual(failed.documentCoverage,first.documentCoverage);assert.equal(f.objects.size,1);
});
