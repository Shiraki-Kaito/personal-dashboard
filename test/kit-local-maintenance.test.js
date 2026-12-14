import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  writeFile,
  readdir,
  rm,
  mkdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeLocalPoll } from "../scripts/kit-local-state.mjs";
import {
  parseLocalState,
  saveLocalState,
  maximumStateBytes,
} from "../scripts/kit-local-storage.mjs";
import {
  restorationPlan,
  restoreSnapshot,
  restoreWithReport,
  renderLocalReport,
} from "../scripts/kit-local-maintenance.mjs";
const row = {
  identity: { termId: "2026", courseId: "A", assignmentId: "P1" },
  title: "<script>fixture</script>",
  deadline: "2026-12-08T01:00:00+09:00",
  status: "未提出",
  submitted: false,
};
const data = (r) => ({
  complete: true,
  failedCourses: 0,
  count: 1,
  assignments: [r],
});
const first = () => mergeLocalPoll(null, data(row), "2026-12-08T00:00:00Z");

test("復元後の画面を即時更新し、画面だけの失敗と復元結果を区別する", async () => {
  const root = await mkdtemp(join(tmpdir(), "kit-restore-report-"));
  try {
    const file = join(root, "state.json"),
      text = JSON.stringify(first());
    await writeFile(file, text);
    const result = await restoreWithReport(
      file,
      text,
      restorationPlan(text, text).confirmation,
    );
    assert.equal(result.reportUpdated, true);
    assert.match(
      await readFile(join(root, "direct-report.html"), "utf8"),
      /バックアップを復元しました/,
    );
    await mkdir(join(root, "direct-report.html.tmp"));
    const current = await readFile(file, "utf8");
    const partial = await restoreWithReport(
      file,
      text,
      restorationPlan(current, text).confirmation,
    );
    assert.equal(partial.restored, 1);
    assert.equal(partial.reportUpdated, false);
    assert.equal(
      JSON.parse(await readFile(file, "utf8")).error,
      "restored-needs-refresh",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("バックアップ内の締切・提出状態の破損や未知のID属性を拒否する", () => {
  for (const patch of [
    { deadline: "2026-02-30T12:00:00+09:00" },
    { status: "不明" },
    { status: "提出済", submitted: false },
    { submitted: "false" },
    { title: {} },
    { startsAt: "invalid" },
    { identity: { ...row.identity, secret: "fixture" } },
  ]) {
    const broken = first();
    broken.items["2026:A:P1"].row = { ...row, ...patch };
    assert.throws(() => parseLocalState(JSON.stringify(broken)));
  }
});
test("変更前後を保存し、再取得で履歴を増殖させない", () => {
  const state = mergeLocalPoll(
    first(),
    data({ ...row, title: "new", status: "提出済", submitted: true }),
    "2026-12-08T00:01:00Z",
  );
  assert.equal(state.changes.length, 1);
  assert.equal(state.changes[0].fields.title.before, row.title);
  assert.equal(
    mergeLocalPoll(
      state,
      data({ ...row, title: "new", status: "提出済", submitted: true }),
      "2026-12-08T00:02:00Z",
    ).changes.length,
    1,
  );
});
test("履歴上限でも課題を消さず省略件数を表示する", () => {
  const prior = {
    ...first(),
    changes: Array(1000).fill({ at: "fixture", key: "2026:A:P1", fields: {} }),
  };
  const state = mergeLocalPoll(prior, data({ ...row, title: "new" }), "later");
  assert.equal(state.changes.length, 1000);
  assert.equal(state.omittedChanges, 1);
  assert.equal(Object.keys(state.items).length, 1);
});
test("容量超過・異常ID・余分な秘密フィールドを拒否する", () => {
  assert.throws(() => parseLocalState(" ".repeat(maximumStateBytes + 1)));
  assert.throws(() =>
    parseLocalState(JSON.stringify({ ...first(), token: "fixture" })),
  );
  const state = structuredClone(first());
  state.items["2026:A:P1"].row.identity.assignmentId = "P2";
  assert.throws(() => parseLocalState(JSON.stringify(state)));
});
test("実ファイルのバックアップと復元、変更後の確認値拒否、原本退避", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kit-maintenance-"));
  try {
    const file = join(dir, "state.json");
    await saveLocalState(file, first());
    const second = mergeLocalPoll(
      first(),
      data({ ...row, title: "new" }),
      "2026-12-08T00:01:00Z",
    );
    await saveLocalState(file, second);
    const backup = await readFile(file + ".previous", "utf8"),
      current = await readFile(file, "utf8");
    assert.equal(
      parseLocalState(backup).items["2026:A:P1"].row.title,
      row.title,
    );
    const plan = restorationPlan(current, backup);
    await writeFile(file, current + " ");
    await assert.rejects(() =>
      restoreSnapshot(file, backup, plan.confirmation),
    );
    const next = restorationPlan(await readFile(file, "utf8"), backup);
    assert.equal(await restoreSnapshot(file, backup, next.confirmation), 1);
    assert.equal(
      parseLocalState(await readFile(file, "utf8")).error,
      "restored-needs-refresh",
    );
    assert.equal(
      (await readdir(dir)).filter((n) => n.includes("before-restore")).length,
      1,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("ローカル画面は外部通信を禁止して原文をHTMLエスケープする", () => {
  const html = renderLocalReport(first(), null);
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("default-src 'none'"));
});
