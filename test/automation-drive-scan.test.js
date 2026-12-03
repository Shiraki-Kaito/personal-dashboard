import test from "node:test";
import assert from "node:assert/strict";
import { scanAutomationDrive } from "../src/automation-drive-scan.js";
const config = { revision: "v1", driveScope: "scope" };
const catalog = Array.from({ length: 7 }, (_, i) => ({
  id: String(i),
  supported: true,
  modifiedTime: "v1",
  folder: "team",
}));
function storage() {
  const data = new Map();
  const store = {
    get: async (k) => structuredClone(data.get(k)),
    put: async (k, v) => data.set(k, structuredClone(v)),
    delete: async (k) => data.delete(k),
    list: async ({ prefix }) =>
      new Map(
        [...data]
          .filter(([k]) => k.startsWith(prefix))
          .map(([k, v]) => [k, structuredClone(v)]),
      ),
    transaction: async (run) => {
      const before = structuredClone(data);
      try {
        return await run(store);
      } catch (error) {
        data.clear();
        for (const [k, v] of before) data.set(k, v);
        throw error;
      }
    },
  };
  return store;
}
const read = async (files) =>
  files.map((file) => ({ ...file, status: "read", facts: [], checks: [] }));
test("全Drive資料を再起動相当の読戻し後も巡回し、全件が揃うまで未完了", async () => {
  const store = storage();
  assert.equal(
    (await scanAutomationDrive(store, config, catalog, 100, read)).complete,
    false,
  );
  assert.equal(
    (await scanAutomationDrive(store, config, catalog, 200, read)).complete,
    false,
  );
  const result = await scanAutomationDrive(store, config, catalog, 300, read);
  assert.equal(result.complete, true);
  assert.equal(result.sources.length, 7);
  const changed = catalog.map((x) => ({ ...x, modifiedTime: "v2" }));
  assert.equal(
    (await scanAutomationDrive(store, config, changed, 400, read)).complete,
    false,
  );
  assert.equal(
    (
      await scanAutomationDrive(
        store,
        { ...config, revision: "v2" },
        catalog,
        500,
        read,
      )
    ).sources.length,
    3,
  );
});
test("取得フィールドの旧版キャッシュを完全取得とせず、新版で再解析する", async () => {
  const store = storage();
  for (const at of [100, 200, 300])
    await scanAutomationDrive(store, config, catalog, at, read);
  const state = await store.get("automation:driveScan");
  await store.put("automation:driveScan", { ...state, parserVersion: 2 });
  for (const [key, value] of await store.list({
    prefix: "automation:driveSource:",
  }))
    await store.put(key, { ...value, parserVersion: 2 });
  const refreshed = await scanAutomationDrive(
    store,
    config,
    catalog,
    400,
    read,
  );
  assert.equal(refreshed.complete, false);
  assert.equal(refreshed.sources.length, 3);
  assert.equal(
    (await store.list({ prefix: "automation:driveSource:" })).size,
    3,
  );
});

test("失敗資料で後続を止めず、不完全読取・未対応形式を隠さない", async () => {
  const store = storage(),
    seen = [];
  const failing = async (files) => {
    seen.push(...files.map((x) => x.id));
    return files.map((x) => ({
      ...x,
      status: x.id === "0" ? "unread" : "read",
      facts: [],
      checks: x.id === "0" ? [{ message: "missing" }] : [],
    }));
  };
  let result;
  for (let now = 100; now <= 300; now += 100)
    result = await scanAutomationDrive(
      store,
      config,
      [...catalog, { id: "pdf", supported: false }],
      now,
      failing,
    );
  assert.equal(new Set(seen).size, 7);
  assert.equal(result.complete, false);
  assert.match(result.notice, /未対応形式 1件/);
});
test("一巡後は失敗資料を再確認しつつ他の資料も更新し、復旧後に完全取得となる", async () => {
  const store = storage();
  const batches = [];
  let failing = true;
  const reader = async (files) => {
    batches.push(files.map((file) => file.id));
    return files.map((file) => ({
      ...file,
      status: failing && file.id === "6" ? "unread" : "read",
      facts: [],
      checks: [],
    }));
  };
  for (const at of [100, 200, 300])
    await scanAutomationDrive(store, config, catalog, at, reader);
  assert.equal(new Set(batches.flat()).size, 7, "未取得資料を先に一巡する");
  const before = await scanAutomationDrive(store, config, catalog, 400, reader);
  assert.equal(before.complete, false);
  assert.equal(
    batches.at(-1).includes("6"),
    true,
    "直近の失敗でも復旧を再確認する",
  );
  assert.equal(
    batches.at(-1).filter((id) => id !== "6").length,
    2,
    "他の資料の更新も進める",
  );
  failing = false;
  const recovered = await scanAutomationDrive(
    store,
    config,
    catalog,
    500,
    reader,
  );
  assert.equal(recovered.complete, true);
  assert.equal(recovered.progress.sourceErrors, 0);
});

test("全件上限・応答欠落・保存上限では省略せず停止", async () => {
  const store = storage();
  await assert.rejects(
    scanAutomationDrive(
      store,
      config,
      Array.from({ length: 201 }, (_, i) => ({ ...catalog[0], id: String(i) })),
      100,
      read,
    ),
    /200資料/,
  );
  await assert.rejects(
    scanAutomationDrive(store, config, catalog, 100, async () => []),
    /不足/,
  );
  const limited = await scanAutomationDrive(
    store,
    config,
    catalog,
    100,
    async (files) =>
      files.map((x) => ({
        ...x,
        status: "read",
        facts: [{ text: "x".repeat(300000) }],
        checks: [],
      })),
  );
  assert.equal(limited.complete, false);
  assert.ok(
    limited.sources.every(
      (x) => x.status === "unread" && x.checks[0].code === "storage_limit",
    ),
  );
  assert.equal((await store.get("automation:driveScan")).splitStorage, true);
});

test("合計96KiBを超える解析結果を資料別に保存し、再読込後も全件照合する", async () => {
  const store = storage();
  const largeRead = async (files) =>
    files.map((file) => ({
      ...file,
      status: "read",
      checks: [],
      facts: [{ taskKey: file.id, text: "架空の根拠".repeat(4000) }],
    }));
  let result;
  for (let at = 100; at <= 300; at += 100)
    result = await scanAutomationDrive(store, config, catalog, at, largeRead);
  assert.equal(result.complete, true);
  assert.equal(result.sources.length, 7);
  assert.equal(
    (await store.list({ prefix: "automation:driveSource:" })).size,
    7,
  );
  assert.ok(
    JSON.stringify(await store.get("automation:driveScan")).length < 1000,
  );
  const smaller = await scanAutomationDrive(
    store,
    config,
    catalog.slice(0, 2),
    400,
    largeRead,
  );
  assert.equal(smaller.sources.length, 2);
  assert.equal(
    (await store.list({ prefix: "automation:driveSource:" })).size,
    2,
  );
});

test("従来の解析記録を引き継ぎ、分割保存の失敗では移行を確定しない", async () => {
  const store = storage();
  const legacy = {
    parserVersion: 6,
    revision: config.revision,
    scope: config.driveScope,
    entries: [
      {
        at: 50,
        modifiedTime: "v1",
        folder: "team",
        source: { id: "0", status: "read", facts: [], checks: [] },
      },
    ],
  };
  await store.put("automation:driveScan", legacy);
  const put = store.put;
  store.put = async (key, value) => {
    if (key === "automation:driveScan") throw Error("disk failure");
    return put(key, value);
  };
  await assert.rejects(
    scanAutomationDrive(store, config, catalog, 100, read),
    /disk failure/,
  );
  assert.deepEqual(await store.get("automation:driveScan"), legacy);
  assert.equal(
    (await store.list({ prefix: "automation:driveSource:" })).size,
    0,
  );
  store.put = put;
  const result = await scanAutomationDrive(store, config, catalog, 200, read);
  assert.equal(result.sources.length, 4);
});

test("本文取得と内容確認を区別し、全件取得後の確認事項は個別判定へ渡す", async () => {
  const result = await scanAutomationDrive(
    storage(),
    config,
    [{ ...catalog[0], name: "fixture" }],
    100,
    async (files) =>
      files.map((x) => ({
        ...x,
        status: "read",
        facts: [],
        checks: [{ message: "日付不明" }, { message: "日付不明" }],
      })),
  );
  assert.equal(result.complete, true);
  assert.match(result.notice, /本文取得 1\/1資料、確認事項なし 0資料/);
  assert.equal(result.diagnostics[0].id, "0");
  assert.equal(result.diagnostics[0].blocking, true);
  assert.equal(result.diagnostics[0].issueCount, 2);
  assert.deepEqual(result.diagnostics[0].issues, ["日付不明"]);
  assert.equal(result.progress.read, 1);
});
