import test from "node:test";
import assert from "node:assert/strict";
import { collectKitRange, defaultKitRange } from "../scripts/kit-range.mjs";
const range = { from: "2026-12-01", to: "2026-12-04" };
const row = {
  identity: { termId: "2026", courseId: "A", assignmentId: "P1" },
  title: "fixture",
};
const ok = (rows = []) => ({
  complete: true,
  failedCourses: 0,
  count: rows.length,
  assignments: rows,
});
const overflow = () => {
  throw Object.assign(Error("limit"), { code: "KIT_RANGE_LIMIT" });
};
test("JSTを基準に過去30日と先60日を取得する", () => {
  assert.deepEqual(defaultKitRange(Date.parse("2026-12-07T16:00:00Z")), {
    from: "2026-11-08",
    to: "2027-02-06",
  });
});
test("200件超過は日付境界で分割し重複課題を統合する", async () => {
  const calls = [];
  const data = await collectKitRange(range, async (part) => {
    calls.push(part);
    if (calls.length === 1) overflow();
    return ok([row]);
  });
  assert.deepEqual(calls.slice(1), [
    { from: "2026-12-01", to: "2026-12-02" },
    { from: "2026-12-03", to: "2026-12-04" },
  ]);
  assert.equal(data.complete, true);
  assert.equal(data.count, 1);
});
test("単日上限・予算切れ・一部失敗を完全取得にしない", async () => {
  for (const [r, read, options] of [
    [{ from: range.from, to: range.from }, overflow, {}],
    [range, overflow, { limit: 1 }],
    [
      range,
      () => {
        throw Error("offline");
      },
      {},
    ],
  ])
    assert.equal((await collectKitRange(r, read, options)).complete, false);
});
test("重複IDや異なる範囲間で食い違う同一IDを拒否する", async () => {
  assert.equal(
    (await collectKitRange(range, async () => ok([row, row]))).complete,
    false,
  );
  let call = 0;
  const data = await collectKitRange(range, async () => {
    call++;
    if (call === 1) overflow();
    return ok([{ ...row, title: call === 2 ? "first" : "second" }]);
  });
  assert.equal(data.complete, false);
});
