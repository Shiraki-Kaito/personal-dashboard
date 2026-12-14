import { ownerId } from "./github.js";
import { InputError } from "./sync.js";

const defaultPolicy = {key:"automation:connection",scope:"project"};
const refreshMarginMs = 10 * 60_000;
const reconnectMessage = "自動登録用GitHub接続を再認可してください";

function validGrant(grant, policy) {
  const scopes = new Set(String(grant.scope || "").split(/[ ,]+/));
  return (
    scopes.has(policy.scope) &&
    [...scopes].every((scope) =>
      [policy.scope, "project", "offline_access"].includes(scope),
    ) &&
    typeof grant.access_token === "string" &&
    grant.access_token.length > 0 &&
    typeof grant.refresh_token === "string" &&
    grant.refresh_token.length > 0 &&
    Number.isSafeInteger(grant.expires_in) &&
    grant.expires_in > 0 &&
    grant.expires_in <= 86400 &&
    Number.isSafeInteger(grant.refresh_token_expires_in) &&
    grant.refresh_token_expires_in > 0 &&
    grant.refresh_token_expires_in <= 366 * 86400
  );
}

export async function connectionView(storage, policy = defaultPolicy) {
  const key = policy.key;
  const value = await storage.get(key);
  return value
    ? {
        state: value.state,
        connectedAt: value.connectedAt,
        checkedAt: value.checkedAt,
        expiresAt: value.expiresAt,
        refreshExpiresAt: value.refreshExpiresAt,
        lastRefreshAt: value.lastRefreshAt || null,
        refreshCount: value.refreshCount || 0,
      }
    : { state: "disconnected" };
}

export async function disconnectAutomation(storage) {
  const key = defaultPolicy.key;
  // 待機中の認可も失効させ、遅れて戻ったコールバックによる再接続を防ぐ。
  await storage.delete(key);
  const flow = await storage.get("auth:flow");
  if (flow?.purpose === "automation") await storage.delete("auth:flow");
}

export async function storeAutomationGrant(
  env,
  storage,
  grant,
  send = fetch,
  now = Date.now(),
  policy = defaultPolicy,
) {
  const key = policy.key;
  if (!validGrant(grant, policy))
    throw new InputError(reconnectMessage + "（期限付きトークンが必要です）");
  const response = await send("https://api.github.com/user", {
    headers: {
      Authorization: "Bearer " + grant.access_token,
      "User-Agent": "personal-dashboard",
    },
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok || (await response.json()).node_id !== ownerId)
    throw new InputError(reconnectMessage);
  const previous = await storage.get(key);
  await storage.put(key, {
    state: "connected",
    owner: ownerId,
    generation: env.SESSION_GENERATION || "1",
    token: grant.access_token,
    refreshToken: grant.refresh_token,
    expiresAt: now + grant.expires_in * 1000,
    refreshExpiresAt: now + grant.refresh_token_expires_in * 1000,
    connectedAt: previous?.connectedAt || now,
    checkedAt: now,
  });
}

export async function automationToken(
  env,
  storage,
  now = Date.now(),
  send = fetch,
  policy = defaultPolicy,
) {
  const key = policy.key;
  let value = await storage.get(key);
  if (
    !value ||
    value.state !== "connected" ||
    value.owner !== ownerId ||
    value.generation !== (env.SESSION_GENERATION || "1") ||
    value.refreshExpiresAt <= now
  )
    throw new InputError(reconnectMessage);
  if (value.expiresAt <= now + refreshMarginMs) {
    if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET)
      throw new InputError("GitHub接続のサーバー設定が必要です");
    // 更新は旧トークンを失効させる。応答喪失・再起動時に無条件再送しない。
    await storage.put(key, { ...value, state: "refresh-unknown" });
    try {
      const response = await send(
        "https://github.com/login/oauth/access_token",
        {
          method: "POST",
          headers: { Accept: "application/json" },
          redirect: "manual",
          signal: AbortSignal.timeout(8000),
          body: new URLSearchParams({
            client_id: env.GITHUB_CLIENT_ID,
            client_secret: env.GITHUB_CLIENT_SECRET,
            grant_type: "refresh_token",
            refresh_token: value.refreshToken,
          }),
        },
      );
      if (!response.ok) throw new Error("refresh failed");
      await storeAutomationGrant(
        env,
        storage,
        await response.json(),
        send,
        now,
        policy,
      );
      const refreshed = await storage.get(key);
      value = {
        ...refreshed,
        lastRefreshAt: now,
        refreshCount: (value.refreshCount || 0) + 1,
      };
      await storage.put(key, value);
    } catch {
      throw new InputError(reconnectMessage + "（トークン更新の結果未確認）");
    }
  } else {
    const identity = await send("https://api.github.com/user", {
      headers: {
        Authorization: "Bearer " + value.token,
        "User-Agent": "personal-dashboard",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
    if (identity.status === 401) {
      await storage.put(key, { ...value, state: "revoked" });
      throw new InputError(reconnectMessage);
    }
    if (!identity.ok)
      throw new InputError(
        "GitHub本人認可を確認できないため自動登録を停止しました",
      );
    if ((await identity.json()).node_id !== ownerId) {
      await storage.put(key, { ...value, state: "revoked" });
      throw new InputError(reconnectMessage);
    }
    await storage.put(key, { ...value, checkedAt: now });
  }
  return value.token;
}
