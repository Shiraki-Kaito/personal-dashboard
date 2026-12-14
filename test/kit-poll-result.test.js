import test from "node:test";
import assert from "node:assert/strict";
import { finishKitPoll } from "../scripts/kit-poll-result.mjs";
import { mergeLocalPoll } from "../scripts/kit-local-state.mjs";
const row = {
  identity: { termId: "2026", courseId: "A", assignmentId: "P1" },
  title: "fixture",
  deadline: "2026-12-09T12:00:00+09:00",
  status: "未提出",
  submitted: false,
};
const data = {
  complete: true,
  failedCourses: 0,
  count: 1,
  assignments: [row],
  coverage: {},
};
const supplemental = {
  complete: false,
  error: null,
  count: 6,
  verified: 0,
  review: Array.from({ length: 6 }, (_, i) => ({
    course: "fixture",
    title: String(i),
    reason: "missing-title-link",
  })),
};
const before = () => ({
  ...mergeLocalPoll(null, data, "2026-12-08T01:00:00Z"),
  supplemental,
});
const now = "2026-12-08T02:00:00Z";
test("通常取得失敗時も既存の課題と保留6件を保持する", () => {
  const prior = before();
  const after = finishKitPoll(
    prior,
    { ...data, complete: false },
    { review: [], error: "not-collected" },
    now,
  );
  assert.deepEqual(after.items, prior.items);
  assert.deepEqual(after.supplemental.review, prior.supplemental.review);
  assert.equal(after.lastSuccess, prior.lastSuccess);
  assert.equal(after.error, "incomplete");
  assert.deepEqual(prior, before());
});
test("自己点検取得失敗を完全取得とせず成功日時を進めない", () => {
  const prior = before();
  const after = finishKitPoll(
    prior,
    data,
    { error: "fetch-or-verification-failed" },
    now,
  );
  assert.equal(after.error, "incomplete");
  assert.equal(after.lastSuccess, prior.lastSuccess);
  assert.deepEqual(after.supplemental.review, prior.supplemental.review);
  assert.equal(after.history.at(-1).ok, false);
});
test("既知の保留があっても両取得成功なら復旧し重複させない", () => {
  const failed = finishKitPoll(
    before(),
    data,
    { error: "fetch-or-verification-failed" },
    now,
  );
  const after = finishKitPoll(
    failed,
    data,
    supplemental,
    "2026-12-08T03:00:00Z",
  );
  assert.equal(after.error, null);
  assert.equal(after.history.at(-1).added, 0);
  assert.equal(Object.keys(after.items).length, 1);
  assert.equal(after.supplemental.review.length, 6);
});
test("初回失敗でも架空の保留や成功日時を作らない", () => {
  const after = finishKitPoll(null, { complete: false }, null, now);
  assert.equal(after.lastSuccess, undefined);
  assert.deepEqual(after.supplemental.review, []);
  assert.equal(after.error, "incomplete");
});
