import { random, challenge, exchange, googleConfigured } from "./drive-auth.js";
import { InputError } from "./sync.js";

const credentialKey = "backup:credential";
const flowKey = "backup:flow";
const sendScope = "https://www.googleapis.com/auth/drive.file";
const emailScope = "https://www.googleapis.com/auth/userinfo.email";
const minute = 60_000;
async function identity(token, send) {
  const response = await send("https://www.googleapis.com/oauth2/v2/userinfo", {
    headers: { Authorization: "Bearer " + token },
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok)
    throw new InputError("バックアップ用Googleアカウントを確認できません");
  const profile = await response.json();
  if (
    profile.verified_email !== true ||
    typeof profile.email !== "string" ||
    typeof profile.id !== "string"
  )
    throw new InputError("バックアップ用Googleアカウントを確認できません");
  return { email: profile.email.toLowerCase(), id: profile.id };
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
export async function backupDriveStatus(env, storage) {
  const credential = await storage.get(credentialKey);
  return {
    available: googleConfigured(env),
    connected:
      googleConfigured(env) &&
      !!credential &&
      !credential.invalid &&
      credential.generation === (env.SESSION_GENERATION || "1"),
    email: credential?.email || null,
    connectedAt: credential?.connectedAt || null,
    lastRefresh: credential?.lastRefresh || null,
  };
}
export async function disconnectBackupDrive(storage) {
  await storage.delete(flowKey);
  await storage.delete(credentialKey);
}
export async function backupDriveConnect(
  request,
  env,
  storage,
  session,
  send = fetch,
) {
  if (!googleConfigured(env))
    throw new InputError("Google OAuthの設定が必要です");
  const url = new URL(request.url),
    redirectUri = url.origin + "/auth/google/callback";
  if (url.pathname === "/auth/backup/start") {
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
    throw new InputError(
      "バックアップ用Google認可を最初からやり直してください",
    );
  await storage.delete(flowKey);
  if (url.searchParams.has("error") || !url.searchParams.get("code"))
    throw new InputError("バックアップの認可は完了していません");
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
    throw new InputError("Driveファイル作成と継続接続の認可が必要です");
  const profile = await identity(grant.access_token, send);
  const previous = await storage.get(credentialKey);
  const folder = await storage.get("backup:folder");
  if (folder && folder.accountId !== profile.id)
    throw new InputError("保存先のGoogleアカウントと一致しません");
  if (previous && previous.accountId !== profile.id)
    throw new InputError("既存のバックアップ接続と異なるアカウントです");
  await storage.put(credentialKey, {
    token: grant.access_token,
    refresh: grant.refresh_token,
    expires: Date.now() + grant.expires_in * 1000,
    email: profile.email,
    accountId: profile.id,
    generation: env.SESSION_GENERATION || "1",
    connectedAt: Date.now(),
    invalid: false,
  });
  return new Response(null, {
    status: 303,
    headers: { Location: "/", "Cache-Control": "no-store" },
  });
}

export async function backupDriveToken(
  env,
  storage,
  send = fetch,
  now = Date.now(),
) {
  if (!(await backupDriveStatus(env, storage)).connected)
    throw new InputError("バックアップ用Driveを認可してください");
  let credential = await storage.get(credentialKey);
  if (credential.expires <= now + 60_000) {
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
    if (
      !validGrant(grant) ||
      (grant.refresh_token !== undefined && (typeof grant.refresh_token !== "string" || !grant.refresh_token)) ||
      (grant.scope && !grant.scope.split(" ").includes(sendScope))
    )
      throw new InputError("バックアップの再認可が必要です");
    const profile = await identity(grant.access_token, send);
    if (
      profile.id !== credential.accountId ||
      profile.email !== credential.email
    )
      throw new InputError("バックアップ用Googleアカウントが一致しません");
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
  return credential;
}
