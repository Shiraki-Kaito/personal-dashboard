import test from "node:test";
import assert from "node:assert/strict";
import { taskOverview } from "../scripts/kit-task-overview.mjs";
import { renderLocalReport } from "../scripts/kit-local-maintenance.mjs";

const now = Date.parse("2026-12-08T12:00:00+09:00");
const success = new Date(now).toISOString();
const entry = (deadline, extra = {}) => ({
  lastSeen: success,
  row: {
    title: "試験課題",
    status: "未提出",
    submitted: false,
    deadline,
    ...extra,
  },
});
test("締切境界・提出済み・取得範囲外を区別し、入力を変更しない", () => {
  const state = {
    lastSuccess: success,
    items: {
      past: entry("2026-12-08T11:59:59+09:00"),
      exact: entry("2026-12-08T12:00:00+09:00"),
      end: entry("2026-12-15T12:00:00+09:00"),
      later: entry("2026-12-15T12:00:01+09:00"),
      done: entry("2026-12-09T12:00:00+09:00", { submitted: true }),
      unknown: entry(null),
      old: {
        ...entry("2026-12-01T12:00:00+09:00"),
        lastSeen: "2026-12-01T00:00:00Z",
      },
    },
  };
  const before = JSON.stringify(state);
  const result = taskOverview(state, now);
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(result).map(([key, rows]) => [key, rows.length]),
    ),
    { overdue: 1, upcoming: 2, later: 1, unknown: 1, unverified: 1 },
  );
  assert.equal(result.upcoming[0], state.items.exact);
  assert.equal(JSON.stringify(state), before);
});
test("成功未確認の記録は対応対象と断定せず、報告HTMLは原文をエスケープする", () => {
  const state = {
    version: 1,
    items: {
      a: entry("2026-12-09T12:00:00+09:00", {
        title: "<img src=x onerror=alert(1)>",
      }),
    },
  };
  assert.equal(taskOverview(state, now).unverified.length, 1);
  const html = renderLocalReport({ ...state, lastSuccess: success }, null, now);
  assert.ok(html.includes("今から7日以内（1件）"));
  assert.ok(html.includes("&lt;img"));
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("開いたままの画面は自動更新されません"));
});
