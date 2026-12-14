import test from "node:test";
import assert from "node:assert/strict";
import { localStatus, staleAfterMs } from "../scripts/kit-local-status.mjs";
const now = Date.parse("2026-12-08T03:00:00Z");
const state = {
  version: 1,
  items: { a: {} },
  lastSuccess: new Date(now - 60000).toISOString(),
};
test("取得後のログイン失敗を古い成功で隠さない", () => {
  const result = localStatus(
    state,
    { at: new Date(now).toISOString(), ok: false, stage: "login" },
    {},
    now,
  );
  assert.equal(result.status, "attention");
  assert.equal(result.count, 1);
  assert.match(result.notices.join(""), /ログイン/);
});
test("復旧成功より古いジョブ失敗は現行障害にしない", () => {
  assert.equal(
    localStatus(
      state,
      { at: new Date(now - 120000).toISOString(), ok: false },
      {},
      now,
    ).status,
    "ok",
  );
});
test("鮮度境界・未取得・壊れた記録・認証停止・ロックを区別して警告", () => {
  assert.equal(
    localStatus(
      { ...state, lastSuccess: new Date(now - staleAfterMs).toISOString() },
      null,
      {},
      now,
    ).stale,
    false,
  );
  assert.equal(
    localStatus(
      { ...state, lastSuccess: new Date(now - staleAfterMs - 1).toISOString() },
      null,
      {},
      now,
    ).stale,
    true,
  );
  assert.equal(localStatus(null, null, {}, now).status, "attention");
  for (const flag of ["invalid", "authBlocked", "pollLock", "loginLock"])
    assert.equal(
      localStatus(state, null, { [flag]: true }, now).status,
      "attention",
    );
  assert.equal(
    localStatus({ ...state, items: [] }, null, {}, now).status,
    "attention",
  );
  assert.equal(
    localStatus(state, { ok: true, at: "broken" }, {}, now).status,
    "attention",
  );
});

test('通信障害を認証失敗やVPN必須と断定しない',()=>{
 const status=localStatus(state,{ok:false,at:new Date(now).toISOString(),stage:'network'},{},now);
 assert.equal(status.status,'attention');assert.ok(status.notices.some(x=>x.includes('直接接続')));assert.ok(!status.notices.some(x=>x.includes('ログイン処理が失敗')));
});
