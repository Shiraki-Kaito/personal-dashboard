import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendJobResult,
  recordJobResult,
} from "../scripts/kit-job-result.mjs";
import { backupHealth } from "../scripts/kit-backup-health.mjs";
import { mergeLocalPoll } from "../scripts/kit-local-state.mjs";
const at = "2026-12-08T01:00:00Z";
const state = () =>
  mergeLocalPoll(
    null,
    { complete: true, failedCourses: 0, count: 0, assignments: [] },
    at,
  );
test("ジョブ履歴は168件に制限し追加情報を保持しない", () => {
  const prior = {
    history: Array(170).fill({
      at,
      ok: true,
      stage: "complete",
      secret: "fixture",
    }),
  };
  const result = appendJobResult(prior, false, "network", at);
  assert.equal(result.history.length, 168);
  assert.equal(result.history.at(-1).ok, false);
  assert.equal(JSON.stringify(result).includes("fixture"), false);
  assert.throws(() => appendJobResult(null, true, "unknown", at));
});
test("通信失敗でも台帳を変更せず画面を再生成し復旧も記録する", async () => {
  const root = await mkdtemp(join(tmpdir(), "kit-job-"));
  try {
    const text = JSON.stringify(state());
    await writeFile(join(root, "direct-poll-state.json"), text);
    assert.equal(
      (await recordJobResult(root, false, "network", at)).reportUpdated,
      true,
    );
    assert.equal(
      await readFile(join(root, "direct-poll-state.json"), "utf8"),
      text,
    );
    const failure = await readFile(join(root, "direct-report.html"), "utf8");
    assert.match(failure, /ネットワーク|通信|接続/);
    await recordJobResult(root, true, "complete", at);
    const result = JSON.parse(
      await readFile(join(root, "direct-job-result.json"), "utf8"),
    );
    assert.equal(result.ok, true);
    assert.equal(result.history.length, 2);
    await writeFile(join(root, "direct-poll.lock"), "");
    assert.equal(
      (await recordJobResult(root, false, "login", at)).reportUpdated,
      false,
    );
    assert.equal(
      await readFile(join(root, "direct-poll-state.json"), "utf8"),
      text,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("破損した結果履歴を上書きしない", async () => {
  const root = await mkdtemp(join(tmpdir(), "kit-job-"));
  try {
    await writeFile(join(root, "direct-job-result.json"), "broken");
    await assert.rejects(recordJobResult(root, true, "complete", at));
    assert.equal(
      await readFile(join(root, "direct-job-result.json"), "utf8"),
      "broken",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("バックアップの正常・破損・未作成を区別する", async () => {
  const root = await mkdtemp(join(tmpdir(), "kit-health-"));
  try {
    await writeFile(
      join(root, "direct-poll-state.json"),
      JSON.stringify(state()),
    );
    await writeFile(join(root, "direct-poll-state.json.previous"), "broken");
    const result = await backupHealth(root);
    assert.deepEqual(
      result.files.map((x) => x.status),
      ["valid", "invalid", "missing"],
    );
    assert.equal(result.offDeviceProtection, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
