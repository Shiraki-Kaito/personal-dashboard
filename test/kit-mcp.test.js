import test from "node:test";
import assert from "node:assert/strict";
import {
  enrichKitAssignments,
  kitTableComplete,
  kitDisplayDate,
  searchKitAssignments,
} from "../scripts/kit-mcp-assignments.mjs";
import {
  kitAssignmentReference,
  diagnoseKitAssignmentIdentity,
} from "../scripts/kit-identity.mjs";
import { envelopeFromMcp } from "../scripts/kit-collector.mjs";
const row = {
  courseAction: "openESyllabus('2026','E0001')",
  course: "架空授業",
  type: "アンケート",
  title: "架空調査",
  startsAt: null,
  deadline: "2026-12-20T23:59:00+09:00",
  status: "未提出",
  submitted: false,
};
test("AJAX検索は応答と旧一覧の置換を待ち、HTTP失敗では成功にしない", async () => {
  for (const ok of [true, false]) {
    const events = [];
    const page = {
      locator: () => ({
        elementHandle: async () => ({
          waitForElementState: async () => events.push("replaced"),
          dispose: async () => events.push("disposed"),
        }),
      }),
      waitForResponse: async (predicate) => {
        assert.equal(
          predicate({
            url: () => "https://example.test/DashboardMyListSearch",
          }),
          false,
        );
        assert.equal(
          predicate({
            url: () =>
              "https://mars41.mars.kanazawa-it.ac.jp/eSylla/DashboardMyListSearch",
          }),
          true,
        );
        return { ok: () => ok };
      },
      getByRole: () => ({ click: async () => events.push("clicked") }),
      waitForSelector: async () => events.push("ready"),
    };
    if (ok) {
      await searchKitAssignments(page);
      assert.deepEqual(events, ["clicked", "replaced", "ready", "disposed"]);
    } else {
      await assert.rejects(() => searchKitAssignments(page));
      assert.deepEqual(events, ["clicked", "disposed"]);
    }
  }
});
const snapshot = (rows) => ({
  info: `全${rows.length}件中 1～${rows.length}件を表示`,
  filter: "",
  length: "-1",
  rows,
});
test("アンケート・ポートフォリオ・自己点検を種別衝突なく識別し未確認形式を拒否", () => {
  assert.equal(
    kitAssignmentReference(
      "javascript:execEnq('2026','E0001','E00001');",
      "2026",
      "アンケート",
    ).assignmentId,
    "enq-E00001",
  );
  assert.equal(
    kitAssignmentReference(
      "javascript:execPortfolio('P00001','E0001');",
      "2026",
      "ポートフォリオ",
    ).assignmentId,
    "portfolio-P00001",
  );
  assert.equal(
    kitAssignmentReference(
      "javascript:execAssEtm('2026','E0001','2','1');",
      "2026",
      "自己点検",
    ).assignmentId,
    "self-2-1",
  );
  assert.equal(
    kitAssignmentReference(
      "javascript:execEnq('2025','E0001','E00001');",
      "2026",
      "アンケート",
    ),
    null,
  );
  assert.equal(
    kitAssignmentReference(
      "javascript:execQuiz('P00001','E0001');",
      "2026",
      "クイズ小テスト",
    ),
    null,
  );
});
test("画面総数・表示数・全件選択・空の検索を照合し日付を厳密に読む", () => {
  assert.equal(kitTableComplete("全23件中 1～23件を表示", 23, "", "-1"), true);
  assert.equal(kitTableComplete("全23件中 1～10件を表示", 10, "", "10"), false);
  assert.equal(
    kitTableComplete("全1件中 1～1件を表示", 1, "絞込み", "-1"),
    false,
  );
  assert.equal(kitDisplayDate("2026/02/30 23:59:00"), null);
  assert.equal(kitDisplayDate("2026/12/20 23:59:00"), row.deadline);
});
test("授業照会を直列化し同一授業を一度だけ取得、MCP応答からIDを保持する", async () => {
  const rows = [
    row,
    { ...row, title: "架空調査2" },
    { ...row, courseAction: "openESyllabus('2026','E0002')" },
  ];
  let active = 0,
    calls = 0;
  const result = await enrichKitAssignments(snapshot(rows), async (action) => {
    assert.equal(active++, 0);
    calls++;
    await Promise.resolve();
    active--;
    const course = action.includes("E0002") ? "E0002" : "E0001";
    return [
      {
        text: "【アンケート】：架空調査",
        href: `javascript:execEnq('2026','${course}','E00001');`,
      },
      {
        text: "【アンケート】：架空調査2",
        href: `javascript:execEnq('2026','${course}','E00002');`,
      },
    ];
  });
  assert.equal(calls, 2);
  assert.equal(result.complete, true);
  const envelope = envelopeFromMcp(
    { content: [{ type: "text", text: JSON.stringify(result) }] },
    { source: "fixture", sequence: 1, from: "2026-12-01", to: "2026-12-31" },
  );
  assert.equal(envelope.outcome, "complete");
  assert.equal(envelope.assignments[0].identity.assignmentId, "enq-E00001");
  assert.equal(JSON.stringify(result).includes("courseAction"), false);
});
test("授業取得失敗は部分取得、同じIDの別行は両方のIDを停止", async () => {
  const failed = await enrichKitAssignments(snapshot([row]), async () => {
    throw Error("private error");
  });
  assert.equal(failed.complete, false);
  assert.equal(failed.failedCourses, 1);
  assert.equal(failed.assignments[0].identityReason, "course-fetch-failed");
  assert.equal(JSON.stringify(failed).includes("private error"), false);
  const duplicate = await enrichKitAssignments(
    snapshot([row, { ...row, title: "別タイトル" }]),
    async () => [
      {
        text: "【アンケート】：架空調査",
        href: "javascript:execEnq('2026','E0001','E00001');",
      },
      {
        text: "【アンケート】：別タイトル",
        href: "javascript:execEnq('2026','E0001','E00001');",
      },
    ],
  );
  assert.ok(
    duplicate.assignments.every(
      (row) => row.identity === null && row.identityReason === "duplicate-id",
    ),
  );
});

test("確認済みクイズIDを読み、年度違い・別形式・種別混同を拒否する", () => {
  const href = "javascript:execQuiz('2026','E0001','Q00001');";
  assert.deepEqual(kitAssignmentReference(href, "2026", "クイズ小テスト"), {
    termId: "2026",
    courseId: "E0001",
    assignmentId: "quiz-Q00001",
  });
  assert.equal(kitAssignmentReference(href, "2025", "クイズ小テスト"), null);
  assert.equal(kitAssignmentReference(href, "2026", "アンケート"), null);
  assert.equal(
    kitAssignmentReference(href + "alert(1)", "2026", "クイズ小テスト"),
    null,
  );
  assert.equal(
    kitAssignmentReference(href, "2026", "プロジェクトデザインチーム課題"),
    null,
  );
});
test("実画面の0件形式を完全取得と区別して照合する", () => {
  assert.equal(kitTableComplete("全0件中 0件を表示", 0, "", "-1"), true);
  assert.equal(kitTableComplete("全0件中 0件を表示", 1, "", "-1"), false);
  assert.equal(kitTableComplete("全0件中 0件を表示", 0, "検索語", "-1"), false);
});

test("識別停止の原因を区別し、曖昧なタイトルでIDを採用しない", () => {
  const link = {
    text: "【アンケート】：架空調査",
    href: "javascript:execEnq('2026','E0001','E00001');",
  };
  const diagnose = (rows, links) =>
    diagnoseKitAssignmentIdentity(row, rows, links);
  assert.deepEqual(diagnose([row], []), {
    identity: null,
    reason: "missing-title-link",
  });
  assert.equal(diagnose([row, row], [link]).reason, "ambiguous-list-title");
  assert.equal(diagnose([row], [link, link]).reason, "ambiguous-title-link");
  assert.equal(
    diagnose([row], [{ ...link, href: "javascript:unknown()" }]).reason,
    "unsupported-link",
  );
  assert.equal(
    diagnose([row], [{ ...link, href: link.href.replace("E0001", "E0002") }])
      .reason,
    "course-mismatch",
  );
  assert.equal(diagnose([row], [link]).reason, null);
  assert.equal(diagnose([row], [link]).identity.assignmentId, "enq-E00001");
});
