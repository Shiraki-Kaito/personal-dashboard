import test from "node:test";
import assert from "node:assert/strict";
import { partitionSupplemental } from "../scripts/kit-supplemental.mjs";
test("照合済みだけ採用しリンク欠落を別の確認一覧へ保持する", () => {
  const action = "openESyllabus('2026','ABC')";
  const row = {
    title: "fixture",
    type: "自己点検",
    status: "未提出",
    submitted: false,
    deadline: "2026-12-08T12:00:00+09:00",
    identity: { termId: "2026", courseId: "ABC", assignmentId: "self-2-0" },
  };
  const raw = {
    rows: [0, 1].map(() => ({
      cells: ["", "", "", "", "2026/12/08 12:00:00", "未提出"],
      courseAction: action,
    })),
  };
  const links = [
    {
      action,
      links: [
        {
          text: "【自己点検】：fixture",
          href: "javascript:execAssEtm('2026','ABC','2','0')",
        },
      ],
    },
  ];
  const result = partitionSupplemental(raw, links, {
    assignments: [
      row,
      {
        ...row,
        title: "missing",
        identity: null,
        identityReason: "missing-title-link",
      },
    ],
  });
  assert.equal(result.verified.length, 1);
  assert.equal(result.review.length, 1);
  assert.equal(result.review[0].reason, "missing-title-link");
  assert.equal(result.review[0].identity, undefined);
});
