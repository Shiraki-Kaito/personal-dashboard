import test from "node:test";
import assert from "node:assert/strict";
import {
  automationToken,
  storeAutomationGrant,
  connectionView,
  disconnectAutomation,
} from "../src/automation-connection.js";
import { login, logout } from "../src/auth.js";
import { ownerId } from "../src/github.js";
const now = Date.parse("2026-11-30T00:00:00Z");
const env = { GITHUB_CLIENT_ID: "fixture", GITHUB_CLIENT_SECRET: "fixture" };
const grant = {
  access_token: "fixture-access",
  refresh_token: "fixture-refresh",
  scope: "project offline_access",
  expires_in: 28800,
  refresh_token_expires_in: 15897600,
};
function storage() {
  const map = new Map();
  return {
    get: async (k) => map.get(k),
    put: async (k, v) => map.set(k, structuredClone(v)),
    delete: async (k) => map.delete(k),
  };
}
const identity = async () => Response.json({ node_id: ownerId });
test("ログアウト・再起動相当でも無人接続が残り、表示に秘密値を含めない", async () => {
  const store = storage();
  await storeAutomationGrant(env, store, grant, identity, now);
  await logout(store);
  assert.equal(
    await automationToken(env, store, now + 3600000, identity),
    grant.access_token,
  );
  assert.equal((await connectionView(store)).state, "connected");
  assert.doesNotMatch(
    JSON.stringify(await connectionView(store)),
    /fixture|refreshToken|token/,
  );
});
test("期限前に一度だけ更新し、本人照合済みの新トークンで継続する", async () => {
  const store = storage();
  await storeAutomationGrant(env, store, grant, identity, now);
  let refresh = 0;
  const send = async (url, options) => {
    if (url.endsWith("access_token")) {
      refresh++;
      assert.equal(options.body.get("grant_type"), "refresh_token");
      return Response.json({
        ...grant,
        access_token: "rotated",
        refresh_token: "rotated-refresh",
      });
    }
    return identity();
  };
  const at = now + 28800000 - 600000;
  assert.equal(await automationToken(env, store, at, send), "rotated");
  assert.equal(
    await automationToken(env, store, at + 3600000, send),
    "rotated",
  );
  assert.equal(refresh, 1);
  const view = await connectionView(store);
  assert.equal(view.lastRefreshAt, at);
  assert.equal(view.refreshCount, 1);
  assert.doesNotMatch(JSON.stringify(view), /rotated|refreshToken/);
});
test("更新応答喪失後は再起動相当でも再送せず、再認可を要求する", async () => {
  const store = storage();
  await storeAutomationGrant(env, store, grant, identity, now);
  let calls = 0;
  const send = async () => {
    calls++;
    throw Error("fixture network loss");
  };
  await assert.rejects(
    automationToken(env, store, now + 28800000, send),
    /再認可/,
  );
  await assert.rejects(
    automationToken(env, store, now + 32400000, send),
    /再認可/,
  );
  assert.equal(calls, 1);
  assert.equal((await connectionView(store)).state, "refresh-unknown");
});
test("権限過多・無期限・別人は接続できず、失効・世代変更時も停止する", async () => {
  const store = storage();
  for (const bad of [
    { ...grant, scope: "project repo" },
    { ...grant, expires_in: undefined },
    { ...grant, expires_in: "28800" },
  ])
    await assert.rejects(storeAutomationGrant(env, store, bad, identity, now));
  await assert.rejects(
    storeAutomationGrant(
      env,
      store,
      grant,
      async () => Response.json({ node_id: "other" }),
      now,
    ),
  );
  await storeAutomationGrant(env, store, grant, identity, now);
  await assert.rejects(
    automationToken({ ...env, SESSION_GENERATION: "2" }, store, now, identity),
  );
  await assert.rejects(
    automationToken(
      env,
      store,
      now,
      async () => new Response("", { status: 401 }),
    ),
  );
  assert.equal((await connectionView(store)).state, "revoked");
});
test("解除は遅延認可も無効化し、通常ログイン用flowは壊さない", async () => {
  const store = storage();
  await store.put("auth:flow", { purpose: "automation" });
  await disconnectAutomation(store);
  assert.equal(await store.get("auth:flow"), undefined);
  await store.put("auth:flow", { purpose: "login" });
  await disconnectAutomation(store);
  assert.equal((await store.get("auth:flow")).purpose, "login");
});
test("専用認可コールバックは画面ログインを作らず、scopeとPKCE/stateを検証する", async () => {
  const store = storage();
  const start = await login(
    new Request("https://unit.test/auth/login"),
    env,
    store,
    identity,
    "automation",
  );
  const url = new URL(start.headers.get("location"));
  assert.equal(url.searchParams.get("scope"), "project offline_access");
  const request = new Request(
    "https://unit.test/auth/callback?code=fixture&state=" +
      url.searchParams.get("state"),
    { headers: { cookie: start.headers.get("set-cookie").split(";")[0] } },
  );
  const send = async (url) =>
    url.endsWith("/user") ? identity() : Response.json(grant);
  assert.equal((await login(request, env, store, send)).status, 303);
  assert.equal(await store.get("session"), undefined);
  assert.equal((await connectionView(store)).state, "connected");
  assert.equal((await login(request, env, store, send)).status, 403);
});
