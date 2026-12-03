import test from "node:test";
import assert from "node:assert/strict";
import { documentFacts } from "../src/progress-evidence.js";
import { driveTaskCandidates } from "../src/task-sources.js";
const now = Date.parse("2026-12-02T03:00:00Z");
const p = (text) => ({
  paragraph: { elements: [{ textRun: { content: text } }] },
});
const table = (rows) => ({
  startIndex: 10,
  table: {
    tableRows: rows.map((row) => ({
      tableCells: row.map((value) => ({ content: [p(value)] })),
    })),
  },
});
const doc = (rows) => ({
  body: { content: [p("2026-12-02 定例"), table(rows)] },
});
const source = { id: "fixture", name: "fixture" };
const header = ["タスク", "担当者", "状態", "記録日", "期限"];
test("同じ日の同名作業で本人と別人の担当が競合すると登録しない", async () => {
  const a = parse([header, ["原稿を作る", "本人", "TODO", "2026-12-02", ""]]);
  const b = {
    ...parse([header, ["原稿を作る", "別人", "TODO", "2026-12-02", ""]]),
    id: "other",
  };
  const candidates = await driveTaskCandidates([a, b], now);
  assert.equal(candidates[0].ready, false);
  assert.match(candidates[0].reason, /担当者/);
});
test("表内の子項目を独立した作業として登録しない", () => {
  const document = doc([
    ["担当者", "Next Actions"],
    ["本人", "原稿作成"],
  ]);
  document.body.content[1].table.tableRows[1].tableCells[1].content.push({
    paragraph: {
      bullet: { nestingLevel: 1 },
      elements: [{ textRun: { content: "タイトルを確認" } }],
    },
  });
  const result = documentFacts(document, source, ["本人"]);
  assert.equal(result.facts.length, 0);
  assert.ok(
    result.checks.some((check) => check.code === "doc_table" && !check.scope),
  );
});
const parse = (rows) => ({
  ...source,
  ...documentFacts(doc(rows), source, ["本人"]),
  status: "read",
});

test("状態のない対応事項は同じ作業だけを保留し、未完了と推測しない", async () => {
  const uncertain = parse([
    ["No.", "対応事項", "担当"],
    ["1", "原稿を作る", "本人"],
  ]);
  assert.equal(uncertain.facts.length, 0);
  assert.equal(uncertain.checks[0].scope, "task");
  assert.equal(uncertain.checks[0].taskKey, "原稿を作る");
  const known = parse([
    header,
    ["原稿を作る", "本人", "TODO", "2026-12-02", ""],
    ["画像を作る", "本人", "TODO", "2026-12-02", ""],
  ]);
  const candidates = await driveTaskCandidates([uncertain, known], now);
  assert.equal(
    candidates.find((item) => item.title === "原稿を作る").ready,
    false,
  );
  assert.equal(
    candidates.find((item) => item.title === "画像を作る").ready,
    true,
  );
});

test("状態なしでも作業名が不明・複数行・未知の列なら資料単位で停止する", () => {
  for (const rows of [
    [
      ["担当", "対応内容"],
      ["本人", ""],
    ],
    [
      ["担当", "対応内容"],
      ["本人", "原稿\n画像"],
    ],
    [
      ["担当", "対応内容", "区分不明"],
      ["本人", "原稿", "別作業"],
    ],
  ]) {
    const result = parse(rows);
    assert.equal(result.facts.length, 0);
    assert.ok(result.checks.some((item) => item.scope !== "task"));
  }
});
test("Docs表は行単位で担当・作業・日付を対応付け、別行の不備で安全な行を止めない", async () => {
  const parsed = parse([
    header,
    ["公開草案を作る", "本人", "TODO", "2026-12-02", "2026-12-05"],
    ["別の作業", "本人", "TODO", "", "不明"],
  ]);
  assert.equal(parsed.facts.length, 1);
  assert.equal(parsed.facts[0].owner, "本人");
  assert.equal(parsed.facts[0].due, "2026-12-05");
  assert.equal(parsed.checks[0].taskKey, "別の作業");
  assert.equal(parsed.checks[0].scope, "task");
  assert.equal((await driveTaskCandidates([parsed], now))[0].ready, true);
});
test("別資料の同じ作業の取消・担当不明・矛盾は登録停止、完了は候補除外", async () => {
  const a = parse([header, ["原稿を作る", "本人", "TODO", "2026-12-02", ""]]);
  for (const state of ["中止", "不明"]) {
    const b = {
      ...parse([header, ["原稿を作る", "本人", state, "2026-12-02", ""]]),
      id: "other",
    };
    assert.equal((await driveTaskCandidates([a, b], now))[0].ready, false);
  }
  const done = {
    ...parse([header, ["原稿を作る", "別担当", "完了", "2026-12-03", ""]]),
    id: "done",
  };
  assert.equal((await driveTaskCandidates([a, done], now)).length, 0);
  const unread = { id: "unread", status: "unread", checks: [], facts: [] };
  assert.equal((await driveTaskCandidates([a, unread], now))[0].ready, false);
});
test("結合セル・不均一な列・曖昧な日付・見出し重複を推測しない", () => {
  for (const change of [
    (d) =>
      (d.body.content[1].table.tableRows[1].tableCells[0].tableCellStyle = {
        columnSpan: 2,
      }),
    (d) => d.body.content[1].table.tableRows[1].tableCells.pop(),
    (d) =>
      (d.body.content[1].table.tableRows[0].tableCells[1].content = [
        p("タスク"),
      ]),
  ]) {
    const d = doc([header, ["A", "本人", "TODO", "2026-12-02", ""]]);
    change(d);
    const parsed = documentFacts(d, source, ["本人"]);
    assert.equal(parsed.facts.length, 0);
    assert.ok(parsed.checks.some((x) => x.scope !== "task"));
  }
  const parsed = parse([
    header,
    ["A", "本人", "TODO", "2026-12-02 または2026-12-03", ""],
  ]);
  assert.equal(parsed.facts.length, 0);
  assert.equal(parsed.checks[0].scope, "task");
});
test("担当・完了・Next Actionsの横並び表は議事録の日付を使い、更新日時は使わない", () => {
  const parsed = parse([
    ["担当者", "完了", "Next Actions"],
    ["本人", "草案を作成", "校正を依頼"],
    ["別人", "", "画像を作成"],
  ]);
  assert.deepEqual(
    parsed.facts.map((x) => [x.kind, x.personal, x.date]),
    [
      ["done", true, "2026-12-02"],
      ["next", true, "2026-12-02"],
      ["next", false, "2026-12-02"],
    ],
  );
  const noDate = documentFacts(
    {
      body: {
        content: [
          table([
            ["担当者", "完了", "Next Actions"],
            ["本人", "", "校正を依頼"],
          ]),
        ],
      },
    },
    { ...source, modifiedTime: "2026-12-02" },
    ["本人"],
  );
  assert.equal(noDate.facts.length, 0);
});

test("実資料の空欄の名簿表をタスクにせず、空白区切りの年を持つ議事録日を認識する", () => {
  const d = {
    body: {
      content: [
        p("2026 11/30 議事録"),
        table([
          ["担当者", "完了", "Next Actions"],
          ["本人", "", "校正を依頼"],
        ]),
        table([
          ["名前", ""],
          ["メンバーA", ""],
          ["メンバーB", ""],
        ]),
      ],
    },
  };
  const result = documentFacts(d, source, ["本人"]);
  assert.equal(result.facts.length, 1);
  assert.equal(result.facts[0].date, "2026-11-30");
  assert.equal(result.checks.length, 0);
});

test("人物チップだけの連絡先表は名簿として扱い、作業本文が混じれば保留する", () => {
  const roster = table([
    ["名前", ""],
    ["架空メンバー", ""],
  ]);
  const cell = roster.table.tableRows[1].tableCells[1];
  cell.content = [
    {
      paragraph: {
        elements: [
          { person: { personProperties: { name: "Example Member" } } },
          { textRun: { content: "\n" } },
        ],
      },
    },
  ];
  const d = {
    body: {
      content: [
        p("2026-12-02 定例"),
        table([
          ["担当者", "完了", "Next Actions"],
          ["本人", "", "原稿を校正"],
        ]),
        roster,
      ],
    },
  };
  assert.equal(documentFacts(d, source, ["本人"]).checks.length, 0);
  cell.content[0].paragraph.elements.push({
    textRun: { content: "資料を提出" },
  });
  assert.ok(
    documentFacts(d, source, ["本人"]).checks.some(
      (check) => check.code === "doc_table",
    ),
  );
});

test("実資料のテンプレ略称タブを除外し、同語を含む通常の作業名は除外しない", () => {
  const make = (title, task) => ({
    tabProperties: { title, tabId: title },
    documentTab: doc([header, [task, "本人", "TODO", "2026-12-02", ""]]),
  });
  const d = {
    tabs: [
      make("定例", "原稿を校正"),
      make("テンプレ", "ひな型の作業"),
      make("テンプレートを改善する定例", "ひな型を改訂"),
    ],
  };
  const result = documentFacts(d, source, ["本人"]);
  assert.deepEqual(
    result.facts.map((fact) => fact.text),
    ["原稿を校正", "ひな型を改訂"],
  );
  assert.equal(result.checks.length, 0);
});

test("別資料の作業を特定できる不備は無関係なタスクを止めない", async () => {
  const good = parse([
    header,
    ["原稿を校正", "本人", "TODO", "2026-12-02", ""],
  ]);
  const other = {
    ...parse([header, ["別の作業", "本人", "不明", "2026-12-02", ""]]),
    id: "other",
  };
  assert.equal(other.facts.length, 0);
  assert.ok(other.checks.every((x) => x.scope === "task"));
  assert.equal((await driveTaskCandidates([good, other], now))[0].ready, true);
  const ambiguous = parse([
    ["タスク", "作業", "担当者", "Next Actions"],
    ["A", "B", "本人", "C"],
  ]);
  assert.equal(ambiguous.facts.length, 0);
  assert.ok(ambiguous.checks.some((x) => x.scope !== "task"));
});
