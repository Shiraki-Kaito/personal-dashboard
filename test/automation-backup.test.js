import { encryptBackup, decryptBackup } from "../public/backup-crypto.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createBackup, backupPlan, restoreBackup } from "../src/backup.js";
import { registerCandidate } from "../src/task-registration.js";
import { ownerId } from "../src/github.js";
import { assertBackupEnvelope } from "../public/backup-format.js";

const env = {
  PROJECT_CONFIG: JSON.stringify({
    projects: [
      { project: "p", status_field: "s", due_field: "d", mode: "production" },
    ],
  }),
};
const id = "a".repeat(64);
const key = "automation:registration:p:" + id;
function memory() {
  const values = new Map();
  const storage = {
    get: async (key) => {
      assert.doesNotMatch(key, /connection|credential|session/);
      return structuredClone(values.get(key));
    },
    put: async (key, value) => values.set(key, structuredClone(value)),
    list: async ({ prefix, limit }) =>
      new Map(
        [...values].filter(([key]) => key.startsWith(prefix)).slice(0, limit),
      ),
    transaction: async (action) => action(storage),
  };
  return storage;
}
async function fixture() {
  const storage = memory();
  await storage.put("automation:config", {
    project: "p",
    accountIds: ["account"],
    sourceIds: [],
    reporter: "",
    driveScope: null,
    enabled: true,
    revision: "old",
  });
  await storage.put(key, {
    project: "p",
    candidateId: id,
    operationId: "12345678-1234-1234-1234-123456789012",
    title: "架空の提出",
    body: "架空の根拠",
    createdAt: 100,
    phase: "confirmed",
    itemId: "old-item",
    token: "must-not-export",
  });
  return createBackup(env, storage);
}
test("自動登録バックアップは認証を読まず、停止・再照合状態へ復元する", async () => {
  const original = await fixture();
  const password = "synthetic-recovery-test-password";
  const envelope = await encryptBackup(JSON.stringify(original), password);
  const backup = JSON.parse(
    await decryptBackup(JSON.parse(JSON.stringify(envelope)), password),
  );
  assertBackupEnvelope(backup);
  assert.equal(JSON.stringify(backup).includes("must-not-export"), false);
  const storage = memory();
  const plan = await backupPlan(env, storage, backup);
  assert.equal(plan.automationRecords, 1);
  await restoreBackup(env, storage, backup, plan.checksum);
  assert.equal((await storage.get("automation:config")).enabled, false);
  assert.equal((await storage.get(key)).phase, "unknown");
  assert.equal((await storage.get(key)).itemId, undefined);
  await assert.rejects(restoreBackup(env, storage, backup, plan.checksum));
  let reads = 0;
  const result = await registerCandidate(
    storage,
    "p",
    { id },
    async (query) => {
      assert.match(query, /^query/);
      reads++;
      return {
        viewer: { id: ownerId },
        node: {
          id: "p",
          public: false,
          owner: { id: ownerId },
          items: { totalCount: 0, nodes: [], pageInfo: { hasNextPage: false } },
        },
      };
    },
  );
  assert.equal(reads, 1);
  assert.equal(result.phase, "unknown");
});
test("別Project・重複・壊れた履歴・上限超過を復元前に拒否する", async () => {
  const backup = await fixture();
  for (const mutate of [
    (b) => (b.automation.records[0].project = "other"),
    (b) => b.automation.records.push(b.automation.records[0]),
    (b) => (b.automation.records[0].candidateId = "invalid"),
    (b) => (b.automation.config.sourceIds = ["invalid:source"]),
    (b) => (b.automation.records = Array(1001).fill(b.automation.records[0])),
  ]) {
    const candidate = structuredClone(backup);
    mutate(candidate);
    await assert.rejects(backupPlan(env, memory(), candidate));
  }
});

test("復元後は既存タスクを照合して回収し、変更・重複・アーカイブを上書きしない", async () => {
  const backup = await fixture();
  const record = backup.automation.records[0];
  record.body += `\n<!-- personal-dashboard-task:${record.operationId} -->`;
  const original = {
    id: "existing-task",
    isArchived: false,
    content: { title: record.title, body: record.body },
  };
  for (const [items, expected] of [
    [[original], "confirmed"],
    [
      [
        {
          ...original,
          content: { ...original.content, title: "GitHubで変更済み" },
        },
      ],
      "conflict",
    ],
    [
      [
        {
          ...original,
          content: { ...original.content, body: record.body + "\n追記" },
        },
      ],
      "conflict",
    ],
    [[{ ...original, isArchived: true }], "conflict"],
    [[original, { ...original, id: "duplicate-task" }], "conflict"],
  ]) {
    const store = memory();
    const plan = await backupPlan(env, store, backup);
    await restoreBackup(env, store, backup, plan.checksum);
    const before = structuredClone(items);
    let reads = 0;
    const result = await registerCandidate(
      store,
      "p",
      { id },
      async (query) => {
        assert.match(query, /^query/, "復元後に作成・更新のmutationを送らない");
        reads++;
        return {
          viewer: { id: ownerId },
          node: {
            id: "p",
            public: false,
            owner: { id: ownerId },
            items: {
              totalCount: items.length,
              nodes: items,
              pageInfo: { hasNextPage: false },
            },
          },
        };
      },
    );
    assert.equal(reads, 1);
    assert.equal(result.phase, expected);
    assert.equal((await store.get(key)).phase, expected);
    assert.equal((await store.get("automation:config")).enabled, false);
    assert.deepEqual(items, before);
  }
});
test("従来version2のバックアップを引き続き復元できる", async () => {
  const backup = await fixture();
  backup.version = 2;
  delete backup.automation;
  const storage = memory();
  const plan = await backupPlan(env, storage, backup);
  await restoreBackup(env, storage, backup, plan.checksum);
  assert.equal(await storage.get("automation:config"), undefined);
});
