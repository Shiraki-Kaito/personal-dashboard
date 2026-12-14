import test from "node:test";
import assert from "node:assert/strict";
import {
  mergeLocalPoll,
  auditSourceRows,
} from "../scripts/kit-local-state.mjs";
const row = {
  identity: { termId: "2026", courseId: "ABC", assignmentId: "P1" },
  title: "fixture",
  type: "レポート課題",
  deadline: "2026-12-08T12:00:00+09:00",
  status: "未提出",
  submitted: false,
};
const result = (rows) => ({
  complete: true,
  failedCourses: 0,
  count: rows.length,
  assignments: rows,
});
test("再取得・再起動後は同じIDを増殖させず提出状態を更新する", () => {
  const first = mergeLocalPoll(null, result([row]), "a");
  const again = mergeLocalPoll(
    JSON.parse(JSON.stringify(first)),
    result([row]),
    "b",
  );
  assert.equal(Object.keys(again.items).length, 1);
  assert.equal(again.history.at(-1).added, 0);
  const updated = mergeLocalPoll(
    again,
    result([{ ...row, status: "提出済", submitted: true }]),
    "c",
  );
  assert.equal(updated.history.at(-1).changed, 1);
});
test("部分取得・失敗・一覧からの消失で提出済みへ変更しない", () => {
  const first = mergeLocalPoll(null, result([row]), "a");
  const failed = mergeLocalPoll(first, null, "b");
  assert.deepEqual(failed.items, first.items);
  assert.equal(failed.lastSuccess, "a");
  const recovered = mergeLocalPoll(
    JSON.parse(JSON.stringify(failed)),
    result([row]),
    "c",
  );
  assert.equal(recovered.error, null);
  assert.equal(recovered.lastSuccess, "c");
  assert.equal(recovered.history.at(-1).added, 0);
  assert.equal(Object.keys(recovered.items).length, 1);
  assert.deepEqual(mergeLocalPoll(first, result([]), "c").items, first.items);
});
test("重複IDと未確認の状態は拒否する", () => {
  assert.throws(() => mergeLocalPoll(null, result([row, row]), "a"));
  assert.throws(() =>
    mergeLocalPoll(null, result([{ ...row, status: "不明" }]), "a"),
  );
});
test("原画面の締切・提出状況・リンクIDの不一致を検出する", () => {
  const raw = {
    rows: [
      {
        cells: ["", "", "", "", "2026/12/08 12:00:00", "未提出"],
        courseAction: "openESyllabus('2026','ABC')",
      },
    ],
  };
  const links = [
    {
      action: "openESyllabus('2026','ABC')",
      links: [
        {
          text: "【レポート課題】：fixture",
          href: "javascript:execReport('P1','ABC')",
        },
      ],
    },
  ];
  assert.equal(auditSourceRows(raw, links, result([row])).matched, 1);
  for (const change of [
    { deadline: "2026-12-09T12:00:00+09:00" },
    { status: "提出済" },
    { identity: { ...row.identity, assignmentId: "P2" } },
  ])
    assert.throws(() =>
      auditSourceRows(raw, links, result([{ ...row, ...change }])),
    );
});

test("自己点検の年度・回数・区分を照合し別区分を拒否する", () => {
  const self = {
    ...row,
    type: "自己点検",
    title: "fixture",
    identity: { termId: "2026", courseId: "ABC", assignmentId: "self-2-0" },
  };
  const raw = {
    rows: [
      {
        cells: ["", "", "", "", "2026/12/08 12:00:00", "未提出"],
        courseAction: "openESyllabus('2026','ABC')",
      },
    ],
  };
  const links = [
    {
      action: "openESyllabus('2026','ABC')",
      links: [
        {
          text: "【自己点検】：fixture",
          href: "javascript:execAssEtm('2026','ABC','2','0')",
        },
      ],
    },
  ];
  assert.equal(auditSourceRows(raw, links, result([self])).identityMatched, 1);
  assert.throws(() =>
    auditSourceRows(
      raw,
      links,
      result([
        { ...self, identity: { ...self.identity, assignmentId: "self-2-1" } },
      ]),
    ),
  );
});
