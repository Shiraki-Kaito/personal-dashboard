import { envelopeFromLocal } from "../scripts/kit-local-envelope.mjs";
import { renderRegistrationPreview } from "../scripts/kit-registration-view.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { registrationPreview } from "../scripts/kit-registration-preview.mjs";
const now = Date.parse("2026-12-08T12:00:00+09:00"),
  at = new Date(now).toISOString();
function fixture() {
  const items = {};
  for (let i = 0; i < 5; i++)
    items[`2026:A:R${i}`] = {
      firstSeen: at,
      lastSeen: at,
      row: {
        identity: { termId: "2026", courseId: "A", assignmentId: `R${i}` },
        title: "課題",
        deadline: "2026-12-09T12:00:00+09:00",
        submitted: false,
        status: "未提出",
      },
    };
  items["2026:A:R1"].row = {
    ...items["2026:A:R1"].row,
    submitted: true,
    status: "提出済",
  };
  items["2026:A:R2"].row.title = "課題 期限別途";
  items["2026:A:R3"].row.deadline = "2026-12-07T12:00:00+09:00";
  items["2026:A:R4"].lastSeen = "2026-12-01T00:00:00Z";
  return {
    version: 1,
    items,
    history: [],
    lastSuccess: at,
    coverage: { unresolved: [] },
    supplemental: {
      error: null,
      review: Array.from({ length: 6 }, () => ({
        reason: "missing-title-link",
      })),
    },
  };
}
const job = { ok: true, at, stage: "complete" };
test("保留6件を変更せず確認済み課題を個別分類し、再実行と改題でIDが増えない", () => {
  const s = fixture(),
    before = JSON.stringify(s),
    r = registrationPreview(s, job, now);
  assert.deepEqual(r.counts, {
    candidate: 1,
    submitted: 1,
    "deadline-in-title": 1,
    "deadline-passed": 1,
    "outside-latest-scope": 1,
  });
  assert.equal(r.pendingIdentityCount, 6);
  assert.equal(r.registrationEnabled, false);
  assert.equal(JSON.stringify(s), before);
  assert.deepEqual(registrationPreview(s, job, now), r);
  s.items["2026:A:R0"].row.title = "改題";
  assert.deepEqual(registrationPreview(s, job, now).rows, r.rows);
});
test("障害・古い情報・復元・部分取得・不正台帳は登録候補にしない", () => {
  for (const change of [
    (s) => (s.error = "restored-needs-refresh"),
    (s) => (s.coverage.unresolved = [{}]),
    (s) => (s.supplemental.error = "failure"),
  ]) {
    const s = fixture();
    change(s);
    assert.equal(
      registrationPreview(s, job, now).counts["collection-unverified"],
      5,
    );
  }
  assert.equal(
    registrationPreview(fixture(), { ok: false, at }, now).counts[
      "collection-unverified"
    ],
    5,
  );
  assert.equal(
    registrationPreview(fixture(), null, now).counts["collection-unverified"],
    5,
  );
  assert.equal(
    registrationPreview(fixture(), job, now + 4 * 3600000).counts[
      "collection-unverified"
    ],
    5,
  );
  const s = fixture();
  s.items["2026:A:R0"].row.submitted = "false";
  assert.throws(() => registrationPreview(s, job, now));
});

test("登録候補画面は未送信と保留を明示し、原文をエスケープする", () => {
  const s = fixture();
  s.items["2026:A:R0"].row.title = "<script>alert(1)</script>";
  const html = renderRegistrationPreview(s, job, now);
  assert.ok(html.includes("ID確認待ち 6件"));
  assert.ok(html.includes("登録候補 1件"));
  assert.ok(html.includes("GitHub上の既存タスクとの照合は未実施"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<details open"));
  const failed = renderRegistrationPreview(s, { ok: false, at }, now);
  assert.ok(failed.includes("登録候補 0件"));
  assert.ok(failed.includes("候補判定を停止"));
  assert.ok(
    renderRegistrationPreview({}, job, now).includes(
      "記録の形式を確認できない",
    ),
  );
});

test("古い成功・未来・未完了ジョブを今回の正常終了に流用しない", () => {
  for (const patch of [
    { at: new Date(now - 1).toISOString() },
    { at: new Date(now + 1).toISOString() },
    { stage: "poll" },
    { stage: null },
  ]) {
    const result = registrationPreview(fixture(), { ...job, ...patch }, now);
    assert.equal(result.counts["collection-unverified"], 5);
    assert.ok(result.blockedReasons.some((x) => x.includes("正常終了")));
  }
  assert.equal(registrationPreview(fixture(), job, now).counts.candidate, 1);
});
test("分類内の表示は締切順で、同じ締切の順序は改題に左右されない", () => {
  const s = fixture();
  s.items["2026:A:R4"].lastSeen = at;
  s.items["2026:A:R4"].row.deadline = "2026-12-08T18:00:00+09:00";
  const r = registrationPreview(s, job, now).rows.filter(
    (x) => x.reason === "candidate",
  );
  assert.deepEqual(
    r.map((x) => x.id),
    ["2026:A:R4", "2026:A:R0"],
  );
  const html = renderRegistrationPreview(s, job, now);
  assert.ok(html.includes("各分類は締切が近い順"));
});

test("ローカル記録をv2へ変換し、保留・範囲外を本文送信から除外する",()=>{
 const s=fixture();s.coverage.requested={from:"2026-12-01",to:"2026-12-31"};
 for(const e of Object.values(s.items)){e.row.course="架空授業";e.row.type="レポート";}
 const before=JSON.stringify(s);
 const p=envelopeFromLocal(s,job,{source:"fixture",sequence:1,now});
 assert.equal(p.version,2);assert.equal(p.assignments.length,4);assert.equal(p.errorCode,"identity");assert.equal(p.verification.unresolvedIdentityCount,6);
 assert.equal(JSON.stringify(p).includes("missing-title-link"),false);assert.equal(JSON.stringify(s),before);
 assert.throws(()=>envelopeFromLocal(s,{ok:false,at},{source:"fixture",sequence:1,now}));
});
