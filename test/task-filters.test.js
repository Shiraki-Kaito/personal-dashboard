import test from "node:test";
import assert from "node:assert/strict";
import { filterTasks, taskFacts } from "../public/task-filters.js";
const options = [
  { id: "open", name: "Todo" },
  { id: "doing", name: "対応中" },
  { id: "done", name: "Done" },
];
const base = {
  title: "研究",
  editable: true,
  accessible: true,
  fieldsComplete: true,
  status: "open",
  due: "2026-12-08",
};
const items = [
  { ...base, id: "a", due: "2026-12-06" },
  { ...base, id: "b", status: "doing" },
  { ...base, id: "c", status: "done", pending: true },
  { ...base, id: "d", fieldsComplete: false },
  { ...base, id: "e", due: null },
  { ...base, id: "f", due: "2026-12-13" },
  { ...base, id: "g", due: "2026-12-14" },
];
const select = (settings) =>
  filterTasks(items, {
    options,
    now: Date.parse("2026-12-07T15:00:00Z"),
    ...settings,
  }).map((x) => x.id);
test("未完了では完了を除外し未確認は残す。状態と検索を組み合わせる", () => {
  assert.deepEqual(select({ scope: "open" }), ["a", "b", "d", "e", "f", "g"]);
  assert.deepEqual(select({ status: "doing", query: "研究" }), ["b"]);
  assert.deepEqual(select({ query: "不一致" }), []);
});
test("日本時間の日付と月曜〜日曜の境界で期限を絞る", () => {
  assert.deepEqual(select({ scope: "overdue" }), ["a"]);
  assert.deepEqual(select({ scope: "week" }), ["b", "f"]);
  assert.deepEqual(select({ scope: "pending" }), ["c"]);
});
test("完了設定を尊重し不正日付や未取得値から期限を推測しない", () => {
  assert.equal(taskFacts({ ...base, due: "2026-02-30" }, options).due, null);
  assert.equal(
    taskFacts({ ...base, status: "doing" }, options, ["doing"]).done,
    true,
  );
  assert.equal(
    taskFacts({ ...base, fieldsComplete: false }, options).due,
    null,
  );
  assert.equal(
    taskFacts({ ...base, status: "removed" }, options).label,
    "状態を再確認",
  );
});
test("期限なし・未取得は最後にし元配列と未同期内容を変更しない", () => {
  const copy = structuredClone(items);
  assert.deepEqual(select({ sort: "due" }), [
    "a",
    "b",
    "c",
    "f",
    "g",
    "d",
    "e",
  ]);
  assert.deepEqual(items, copy);
  assert.equal(
    filterTasks([{ ...base, archived: true }], { scope: "open", options })
      .length,
    0,
  );
});
