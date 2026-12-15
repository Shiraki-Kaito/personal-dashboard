import { random, challenge, exchange, googleConfigured } from "./drive-auth.js";
import { InputError } from "./sync.js";

const credentialKey = "security:gmailCredential";
const flowKey = "security:gmailFlow";
const sendScope = "https://www.googleapis.com/auth/gmail.send";
const emailScope = "https://www.googleapis.com/auth/userinfo.email";
const minute = 60_000;
function recipient(env) {
  const value = env.SECURITY_ALERT_TO;
  if (
    typeof value !== "string" ||
    value.length > 254 ||
    !/^[a-zA-Z0-9._%+-]+@gmail\.com$/.test(value)
  )
    throw new InputError("通知先Gmailをサーバーの非公開設定へ登録してください");
  return value.toLowerCase();
}
const encode = (value) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(value)));
async function identity(token, env, send) {
  const response = await send("https://www.googleapis.com/oauth2/v2/userinfo", {
    headers: { Authorization: "Bearer " + token },
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok)
    throw new InputError("通知用Googleアカウントを確認できません");
  const profile = await response.json();
  if (
    profile.verified_email !== true ||
    profile.email?.toLowerCase() !== recipient(env)
  )
    throw new InputError(
      "通知先と同じ本人のGoogleアカウントで認可してください",
    );
}
function validGrant(grant) {
  return (
    typeof grant.access_token === "string" &&
    grant.access_token.length > 0 &&
    Number.isSafeInteger(grant.expires_in) &&
    grant.expires_in > 0 &&
    grant.expires_in <= 86400
  );
}
export async function gmailNotificationStatus(env, storage) {
  let addressReady = false;
  try {
    recipient(env);
    addressReady = true;
  } catch {}
  const credential = await storage.get(credentialKey);
  return {
    available: addressReady && googleConfigured(env),
    connected:
      addressReady &&
      googleConfigured(env) &&
      !!credential &&
      !credential.invalid &&
      credential.recipient === env.SECURITY_ALERT_TO?.toLowerCase() &&
      credential.generation === (env.SESSION_GENERATION || "1"),
    connectedAt: credential?.connectedAt || null,
    lastRefresh: credential?.lastRefresh || null,
  };
}
export async function disconnectGmailNotification(storage) {
  await storage.delete(flowKey);
  await storage.delete(credentialKey);
}
export async function gmailNotificationConnect(
  request,
  env,
  storage,
  session,
  send = fetch,
) {
  if (!googleConfigured(env))
    throw new InputError("Google OAuthの設定が必要です");
  const email = recipient(env),
    url = new URL(request.url),
    redirectUri = url.origin + "/auth/google/callback";
  if (url.pathname === "/auth/notifications/start") {
    const state = random(),
      verifier = random();
    await storage.put(flowKey, {
      state,
      verifier,
      sessionKey: session.key,
      expires: Date.now() + 10 * minute,
    });
    const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    auth.search = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: sendScope + " " + emailScope,
      access_type: "offline",
      prompt: "consent select_account",
      login_hint: email,
      state,
      code_challenge: await challenge(verifier),
      code_challenge_method: "S256",
    });
    return Response.json({ authorizationUrl: auth.href });
  }
  const flow = await storage.get(flowKey);
  if (
    !flow ||
    flow.expires <= Date.now() ||
    flow.sessionKey !== session.key ||
    flow.state !== url.searchParams.get("state")
  )
    throw new InputError("通知用Google認可を最初からやり直してください");
  await storage.delete(flowKey);
  if (url.searchParams.has("error") || !url.searchParams.get("code"))
    throw new InputError("通知の認可は完了していません");
  const grant = await exchange(
    {
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code: url.searchParams.get("code"),
      code_verifier: flow.verifier,
    },
    send,
  );
  if (
    !validGrant(grant) ||
    typeof grant.refresh_token !== "string" ||
    !grant.refresh_token ||
    !grant.scope?.split(" ").includes(sendScope)
  )
    throw new InputError("Gmail送信と継続接続の認可が必要です");
  await identity(grant.access_token, env, send);
  await storage.put(credentialKey, {
    token: grant.access_token,
    refresh: grant.refresh_token,
    expires: Date.now() + grant.expires_in * 1000,
    recipient: email,
    generation: env.SESSION_GENERATION || "1",
    connectedAt: Date.now(),
    invalid: false,
  });
  return new Response(null, {
    status: 303,
    headers: { Location: "/", "Cache-Control": "no-store" },
  });
}

// 宛先とヘッダーはサーバー設定からのみ作る。読み取り/既読変更/削除のAPIは使わない。
export async function sendGmailNotification(
  env,
  storage,
  message,
  now = Date.now(),
  send = fetch,
  onStage = () => {},
) {
  if (!(await gmailNotificationStatus(env, storage)).connected)
    throw new Error("Notification connection unavailable");
  const email = recipient(env);
  if (
    message.to !== email ||
    typeof message.subject !== "string" ||
    /[\r\n]/.test(message.subject) ||
    message.subject.length > 200 ||
    typeof message.text !== "string" ||
    message.text.length > 2000
  )
    throw new Error("Invalid notification envelope");
  let credential = await storage.get(credentialKey);
  if (credential.expires <= now + minute) {
    onStage("refresh");
    // 応答喪失時は再認可。Googleがrefresh tokenを更新した可能性を無視しない。
    await storage.put(credentialKey, { ...credential, invalid: true });
    const grant = await exchange(
      {
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        grant_type: "refresh_token",
        refresh_token: credential.refresh,
      },
      send,
    );
    if (!validGrant(grant)) throw new Error("Invalid notification grant");
    onStage("identity");
    await identity(grant.access_token, env, send);
    credential = {
      ...credential,
      token: grant.access_token,
      refresh: grant.refresh_token || credential.refresh,
      expires: now + grant.expires_in * 1000,
      lastRefresh: now,
      invalid: false,
    };
    await storage.put(credentialKey, credential);
  }
  const mime = `To: ${email}\r\nFrom: ${email}\r\nSubject: =?UTF-8?B?${encode(message.subject)}?=\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${encode(message.text)}\r\n`;
  onStage("sending");
  const response = await send(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + credential.token,
        "Content-Type": "application/json",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        raw: encode(mime)
          .replaceAll("+", "-")
          .replaceAll("/", "_")
          .replace(/=+$/, ""),
      }),
    },
  );
  if ([401,403,429].includes(response.status)) onStage("rejected");
  if (response.status === 401)
    await storage.put(credentialKey, { ...credential, invalid: true });
  if (!response.ok) throw new Error("Notification delivery not confirmed");
  const result = await response.json();
  if (typeof result.id !== "string" || !result.id)
    throw new Error("Notification delivery not confirmed");
  return { messageId: result.id };
}

// Googleの応答本文や認可URLを画面に出さず、アプリ内で定義した理由だけを返す。
export function notificationAuthorizationError(error, method) {
  const reasons = {
    authentication: "認可コードを交換できませんでした。ダッシュボードから認可を開始してください。",
    network: "Googleとの通信に失敗しました。通信が安定してから再度お試しください。",
    oauth: "Googleが認可コードの交換を受け付けませんでした。通知用OAuthの設定確認が必要です。"
  };
  const message = error instanceof InputError ? error.message :
    Object.hasOwn(reasons, error?.code) ? reasons[error.code] : "通知用Google認可の処理に失敗しました。";
  const headers = {"Cache-Control":"no-store"};
  if (method === "GET") {
    headers["Content-Type"] = "text/plain; charset=utf-8";
    return new Response(message, {status:409, headers});
  }
  return Response.json({error:message}, {status:409, headers});
}
