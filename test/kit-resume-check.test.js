import test from "node:test";
import assert from "node:assert/strict";
import { checkResume, sleepEvidence } from "../scripts/kit-resume-check.mjs";
import { mergeLocalPoll } from "../scripts/kit-local-state.mjs";
const row = {
  identity: { termId: "2026", courseId: "A", assignmentId: "P1" },
  title: "fixture",
  deadline: "2026-12-09T12:00:00+09:00",
  status: "未提出",
  submitted: false,
};
const pending = [
  { course: "fixture A", title: "pending", reason: "missing-title-link" },
];
const baseline = {
  Keys: ["2026:A:P1"],
  Pending: pending,
  RecordedAt: "2026-12-08T05:00:00Z",
  NextRunTime: "2026-12-08T05:30:00Z",
};
const success = "2026-12-08T05:40:00Z";
const state = () => ({
  ...mergeLocalPoll(
    null,
    { complete: true, failedCourses: 0, count: 1, assignments: [row] },
    success,
  ),
  supplemental: { review: pending },
});
const job = { at: success, ok: true };
const evidence = {
  sleepAt: "2026-12-08T05:25:00Z",
  wakeAt: "2026-12-08T05:35:00Z",
};
const check = (s = state(), j = job, e = evidence) =>
  checkResume(baseline, s, j, e, Date.parse("2026-12-08T06:00:00Z"));
test("実行予定をまたぐスリープと復帰後の成功・ID保持を確認する", () => {
  const result = check();
  assert.equal(result.status, "verified");
  assert.equal(result.missingCount, 0);
  assert.equal(JSON.stringify(result).includes("fixture"), false);
});
test("同じ件数でも別IDへの置き換わりを見逃さない", () => {
  const s = state();
  s.items["2026:A:P2"] = s.items["2026:A:P1"];
  delete s.items["2026:A:P1"];
  s.items["2026:A:P2"].row = {
    ...row,
    identity: { ...row.identity, assignmentId: "P2" },
  };
  const result = check(s);
  assert.equal(result.missingCount, 1);
  assert.equal(result.addedCount, 1);
  assert.equal(result.status, "unconfirmed");
});
test("保留の内容変更を検出し新規課題の追加とは区別する", () => {
  const s = state();
  s.supplemental.review = [{ ...pending[0], reason: "other" }];
  assert.equal(check(s).pendingUnchanged, false);
  const extra = state();
  extra.items["2026:A:P2"] = {
    ...extra.items["2026:A:P1"],
    row: { ...row, identity: { ...row.identity, assignmentId: "P2" } },
  };
  assert.equal(check(extra).status, "verified");
  assert.equal(check(extra).addedCount, 1);
});
test("復帰前の成功、最新失敗、部分取得、未来時刻は成功にしない", () => {
  for (const [s, j] of [
    [{ ...state(), lastSuccess: baseline.RecordedAt }, job],
    [state(), { ...job, ok: false }],
    [{ ...state(), error: "incomplete" }, job],
    [{ ...state(), lastSuccess: "2026-12-09T05:40:00Z" }, job],
  ])
    assert.equal(check(s, j).postResumeSuccess, false);
});
test("スリープ未実施・予定時刻外・不正な台帳は成功にしない", () => {
  assert.equal(check(state(), job, {}).sleepObserved, false);
  assert.equal(
    check(state(), job, { ...evidence, wakeAt: "2026-12-08T05:29:00Z" })
      .missedScheduledTime,
    false,
  );

  const malformed = state();
  malformed.items["2026:A:P2"] = malformed.items["2026:A:P1"];
  assert.throws(() => check(malformed));
  assert.throws(() =>
    checkResume(
      { ...baseline, Keys: [...baseline.Keys, ...baseline.Keys] },
      state(),
      job,
      evidence,
    ),
  );
});

test("モダンスタンバイの予定時刻内の取得を復帰後の取得と区別する", () => {
  const during = "2026-12-08T05:32:00Z";
  const result = check(
    { ...state(), lastSuccess: during },
    { ok: true, at: during },
    { ...evidence, mode: "modern-standby" },
  );
  assert.equal(result.status, "verified");
  assert.equal(result.postResumeSuccess, false);
  assert.equal(result.acquisitionTiming, "during-standby");
  assert.equal(
    check(
      { ...state(), lastSuccess: during },
      { ok: true, at: during },
      evidence,
    ).status,
    "unconfirmed",
  );
});
test("電源イベントは種類を混ぜず予定時刻をまたぐ組だけを照合する", () => {
  const kernel = "Microsoft-Windows-Kernel-Power";
  const rows = [
    { provider: kernel, id: 507, at: evidence.wakeAt },
    { provider: kernel, id: 506, at: evidence.sleepAt },
  ];
  assert.deepEqual(sleepEvidence(rows, baseline), {
    ...evidence,
    mode: "modern-standby",
  });
  assert.deepEqual(
    sleepEvidence([rows[0], { ...rows[1], id: 42 }], baseline),
    {},
  );
  assert.deepEqual(
    sleepEvidence(
      rows.map((e) => ({ ...e, provider: "unrelated" })),
      baseline,
    ),
    {},
  );
  assert.deepEqual(sleepEvidence([rows[1]], baseline), {});
});
