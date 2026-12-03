import test from "node:test";
import assert from "node:assert/strict";
import {
  candidateVersion,
  saveCandidateReview,
  reviewCandidate,
  reviewKey,
} from "../src/automation-review.js";
import {
  createAutomationBackup,
  automationRestoreEntries,
} from "../src/automation-backup.js";
import { initializeReviewedFields } from "../src/automation-fields.js";
import { ownerId, RemoteError } from "../src/github.js";
import { settingsFixture } from "./project-fixture.js";
import { automationView } from "../src/task-automation.js";
const config = {
  project: "p",
  revision: "r",
  accountIds: [],
  sourceIds: [],
  reporter: "",
  driveScope: null,
};
const candidate = {
  id: "a".repeat(64),
  kind: "drive",
  title: "架空の資料を確認",
  due: null,
  sourceUrl: "https://example.test/document",
  evidence: "本人の対応事項",
  ready: false,
};
const options = [
  { id: "todo", name: "未完了" },
  { id: "doing", name: "対応中" },
];
test("対応不要の判断を解除すると候補一覧へ戻る", async () => {
  const storage = await fixture();
  await storage.put("automation:run", {
    configRevision: "r",
    candidates: [
      { ...candidate, originalCandidate: candidate, phase: "excluded" },
    ],
  });
  const view = await automationView(
    { PROJECT_CONFIG: '{"projects":[]}' },
    storage,
  );
  assert.equal(view.run.candidates[0].phase, "review");
  assert.equal(view.run.candidates[0].excluded, undefined);
});
test("本人確認済みでも結果不明・競合の表示を登録待ちで隠さない", async () => {
  const storage = await fixture();
  await saveCandidateReview(storage, await input(), options);
  for (const phase of [
    "unknown",
    "conflict",
    "duplicate-review",
    "source-changed",
  ]) {
    await storage.put("automation:run", {
      configRevision: "r",
      candidates: [
        {
          ...candidate,
          originalCandidate: candidate,
          phase,
          reason: "照合を保留",
        },
      ],
    });
    const view = await automationView(
      { PROJECT_CONFIG: '{"projects":[]}' },
      storage,
    );
    assert.equal(view.run.candidates[0].phase, phase);
    assert.equal(view.run.candidates[0].reason, "照合を保留");
  }
});
function store() {
  const data = new Map();
  return {
    get: async (k) => structuredClone(data.get(k)),
    put: async (k, v) => data.set(k, structuredClone(v)),
    delete: async (k) => data.delete(k),
    list: async ({ prefix }) =>
      new Map([...data].filter(([k]) => k.startsWith(prefix))),
  };
}
async function fixture() {
  const storage = store();
  await storage.put("automation:config", config);
  await storage.put("automation:run", {
    configRevision: "r",
    candidates: [candidate],
  });
  return storage;
}
async function input(decision = "accept") {
  return {
    id: candidate.id,
    configRevision: "r",
    version: await candidateVersion(candidate),
    reviewRevision: null,
    decision,
    title: candidate.title,
    status: "doing",
    due: null,
  };
}
test("本人確認を永続化し、古い候補でも明示した状態・期限なしを使う", async () => {
  const s = await fixture();
  await saveCandidateReview(s, await input(), options);
  const review = await s.get(reviewKey("p", candidate.id));
  const result = await reviewCandidate(candidate, review, config);
  assert.equal(result.ready, true);
  assert.equal(result.humanConfirmed, true);
  assert.equal(result.status, "doing");
  assert.equal(result.due, null);
  assert.equal(
    await s.get("automation:registration:p:" + candidate.id),
    undefined,
  );
  const changed = await reviewCandidate(
    { ...candidate, evidence: "新しい根拠" },
    review,
    config,
  );
  assert.equal(changed.ready, false);
  assert.equal(changed.reviewChanged, true);
  assert.equal(
    (await reviewCandidate(candidate, review, { ...config, revision: "new" }))
      .ready,
    false,
  );
});
test("不要判断は同じ内容の再取得で維持し、元情報変更時だけ再確認する", async () => {
  const s = await fixture();
  await saveCandidateReview(s, await input("ignore"), options);
  const review = await s.get(reviewKey("p", candidate.id));
  assert.equal(
    (
      await reviewCandidate(
        { ...candidate, ready: true, reason: "判定理由だけ変化" },
        review,
        config,
      )
    ).excluded,
    true,
  );
  assert.equal(
    (
      await reviewCandidate(
        { ...candidate, sourceVersion: "new" },
        review,
        config,
      )
    ).reviewChanged,
    true,
  );
  await saveCandidateReview(
    s,
    { ...(await input("reset")), reviewRevision: review.revision },
    options,
  );
  assert.equal(await s.get(reviewKey("p", candidate.id)), undefined);
});
test("別画面の変更・古い候補・不正な状態日付・登録開始済みを拒否する", async () => {
  for (const patch of [
    { status: "unknown" },
    { due: "2026-02-30" },
    { version: "old" },
    { configRevision: "old" },
    { id: "bad" },
  ]) {
    const s = await fixture();
    await assert.rejects(
      saveCandidateReview(s, { ...(await input()), ...patch }, options),
    );
  }
  const s = await fixture();
  const request = await input();
  await saveCandidateReview(s, request, options);
  await assert.rejects(saveCandidateReview(s, request, options));
  const review = await s.get(reviewKey("p", candidate.id));
  await s.put("automation:registration:p:" + candidate.id, {
    phase: "unknown",
  });
  await assert.rejects(
    saveCandidateReview(
      s,
      { ...request, reviewRevision: review.revision },
      options,
    ),
  );
});
test("バックアップは判断を保持し、復元時には自動承認を戻さない", async () => {
  const s = await fixture();
  await saveCandidateReview(s, await input(), options);
  const scope = { projects: [{ project: "p" }], drive: null };
  const backup = await createAutomationBackup(s, scope);
  const restored = automationRestoreEntries(
    JSON.parse(JSON.stringify(backup)),
    scope,
  );
  const review = restored.get(reviewKey("p", candidate.id));
  assert.equal(review.title, candidate.title);
  assert.equal(review.due, null);
  assert.equal(
    (
      await reviewCandidate(
        candidate,
        review,
        restored.get("automation:config"),
      )
    ).ready,
    false,
  );
});
function remote() {
  let status = null,
    due = null,
    revision = 1,
    writes = 0,
    lose = false,
    failRead = false;
  const settings = {
    project: "p",
    mode: "production",
    status_field: "s",
    due_field: "d",
    options,
  };
  return {
    settings,
    get writes() {
      return writes;
    },
    set lose(v) {
      lose = v;
    },
    set failRead(v) {
      failRead = v;
    },
    set status(v) {
      status = v;
      revision++;
    },
    get status() {
      return status;
    },
    request: async (query, variables) => {
      if (query.includes("fields(first:")) return settingsFixture(settings);
      if (query.startsWith("mutation")) {
        writes++;
        if (variables.input.fieldId === "s")
          status = variables.input.value?.singleSelectOptionId || null;
        else due = variables.input.value?.date || null;
        revision++;
        if (lose) {
          lose = false;
          failRead = true;
          throw new RemoteError("response lost");
        }
        return {};
      }
      if (failRead) throw new RemoteError("read unavailable");
      return {
        viewer: { id: ownerId },
        node: {
          id: "item",
          updatedAt: String(revision),
          isArchived: false,
          content: { title: candidate.title },
          project: {
            id: "p",
            owner: { id: ownerId },
            items: { totalCount: 1 },
          },
          fieldValues: {
            nodes: [
              { field: { id: "s" }, optionId: status },
              { field: { id: "d" }, date: due },
            ],
            pageInfo: { hasNextPage: false },
          },
        },
      };
    },
  };
}
test("状態・期限は反映を照合し、応答消失後も再送せず復旧する", async () => {
  const s = store(),
    api = remote(),
    confirmed = { ...candidate, status: "doing", due: null };
  api.lose = true;
  assert.equal(
    (
      await initializeReviewedFields(
        s,
        api.settings,
        confirmed,
        "item",
        api.request,
      )
    ).complete,
    false,
  );
  assert.equal(api.writes, 1);
  assert.ok((await s.get("task:p:item")).pending);
  api.failRead = false;
  assert.equal(
    (
      await initializeReviewedFields(
        s,
        api.settings,
        confirmed,
        "item",
        api.request,
      )
    ).complete,
    true,
  );
  assert.equal(api.writes, 1);
  api.status = "todo";
  await initializeReviewedFields(
    s,
    api.settings,
    confirmed,
    "item",
    api.request,
  );
  assert.equal(api.status, "todo");
  assert.equal(api.writes, 1);
});
test("再試行前にGitHub側が変わった場合と他の未同期操作は上書きしない", async () => {
  const s = store(),
    api = remote(),
    confirmed = { ...candidate, status: "doing", due: null };
  api.lose = true;
  await initializeReviewedFields(
    s,
    api.settings,
    confirmed,
    "item",
    api.request,
  );
  api.failRead = false;
  api.status = "todo";
  assert.equal(
    (
      await initializeReviewedFields(
        s,
        api.settings,
        confirmed,
        "item",
        api.request,
      )
    ).complete,
    false,
  );
  assert.equal(api.writes, 1);
  const other = store();
  await other.put("task:p:item", { pending: { id: "manual" } });
  assert.equal(
    (
      await initializeReviewedFields(
        other,
        api.settings,
        confirmed,
        "item",
        api.request,
      )
    ).complete,
    false,
  );
  assert.equal(api.writes, 1);
});
