import { kitRegistrationPreview } from "./kit-preview.js";
import { historicalKitItem, isKitRegistration } from "./kit-registration-history.js";
import { readRequestJson, allowRequest } from "./request-security.js";
import { candidateDigest } from "./task-registration.js";
import {
  validateKitEnvelope,
  kitMaximumBytes,
  kitFreshMs,
  kitId,
  kitSnapshotUsable,
} from "./kit-schema.js";
const reply = (status, error) => Response.json({ error }, { status });
async function importReceipt(storage, payload, duplicate) {
  if (payload.version !== 2)
    return Response.json({ accepted: true, duplicate });
  const stored = await storage.get("kit:state");
  const digest = await candidateDigest(JSON.stringify(payload));
  if (
    stored?.last?.runId !== payload.runId ||
    stored?.digest !== digest ||
    (await candidateDigest(JSON.stringify(stored?.cache || null))) !== digest
  )
    return reply(
      503,
      "保存結果を照合できません。再送時に同じ取得番号を使用してください",
    );
  return Response.json({
    accepted: true,
    duplicate,
    receipt: {
      runId: payload.runId,
      sequence: payload.sequence,
      payloadDigest: digest,
      assignmentCount: stored.cache.assignments.length,
      unresolvedIdentityCount:
        stored.cache.verification.unresolvedIdentityCount,
    },
  });
}
const configured = (env) =>
  kitId(env.KIT_IMPORT_SOURCE) &&
  /^[a-f0-9]{64}$/.test(env.KIT_IMPORT_KEY || "");
export async function kitSignature(
  keyHex,
  timestamp,
  nonce,
  payload,
  signature = null,
) {
  const key = await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(keyHex.match(/../g), (value) => parseInt(value, 16)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    signature ? ["verify"] : ["sign"],
  );
  const message = new TextEncoder().encode(
    `KIT1\nPOST\n/api/kit/import\n${timestamp}\n${nonce}\n${JSON.stringify(payload)}`,
  );
  if (signature)
    return crypto.subtle.verify(
      "HMAC",
      key,
      Uint8Array.from(signature.match(/../g), (value) => parseInt(value, 16)),
      message,
    );
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, message))]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}
// 課題と別の署名済み障害記録。成功時刻・登録対象・取込連番には触れない。
async function recordKitFailure(payload,env,storage,now) {
  const stages=["dns","tls","timeout","http","network","lock","runtime","login","poll","upload"];
  if(payload.source!==env.KIT_IMPORT_SOURCE || Object.keys(payload).length!==4 ||
    !stages.includes(payload.stage) || !Number.isSafeInteger(payload.at) ||
    payload.at>now+30_000 || now-payload.at>300_000)return reply(400,"状態報告が不正です");
  const last=await storage.get("kit:failure");
  if(last?.at>=payload.at)return reply(409,"既に受信した状態です");
  await storage.put("kit:failure",{stage:payload.stage,at:payload.at,source:payload.source});
  return Response.json({accepted:true});
}
// 機械用の狭い入口。既存の本人セッションAPIやGitHub登録をここから呼ばない。
export async function importKit(request, env, storage, now = Date.now()) {
  if (request.method !== "POST") return reply(405, "POSTのみ利用できます");
  if (!configured(env)) return reply(503, "KIT取込は未設定です");
  if (!(await allowRequest(storage, "kit-import", 30, now)))
    return reply(429, "しばらく待って再試行してください");
  if (
    request.headers.has("Origin") ||
    request.headers.get("Content-Type") !== "application/json"
  )
    return reply(403, "機械用取込要求が不正です");
  const timestamp = request.headers.get("X-Kit-Time"),
    nonce = request.headers.get("X-Kit-Nonce"),
    signature = request.headers.get("X-Kit-Signature");
  if (
    !/^\d{13}$/.test(timestamp || "") ||
    Number(timestamp) > now + 30_000 ||
    now - Number(timestamp) > 300_000 ||
    !/^[a-f0-9]{32}$/.test(nonce || "") ||
    !/^[a-f0-9]{64}$/.test(signature || "")
  )
    return reply(401, "取込認証に失敗しました");
  let payload;
  try {
    payload = await readRequestJson(request, kitMaximumBytes);
  } catch (error) {
    return reply(error.status || 400, "KIT入力を読み取れません");
  }
  if (
    !(await kitSignature(
      env.KIT_IMPORT_KEY,
      timestamp,
      nonce,
      payload,
      signature,
    ))
  )
    return reply(401, "取込認証に失敗しました");
  if(payload?.kind==="kit-failure"){
    // 署名済みの時刻を単調増加で保存。同じ失敗の再送では状態を変更しない。
    return recordKitFailure(payload,env,storage,now);
  }
  try {
    validateKitEnvelope(payload);
  } catch {
    return reply(400, "KIT入力の形式が不正です");
  }
  if (payload.source !== env.KIT_IMPORT_SOURCE)
    return reply(403, "取得元が一致しません");
  if (Date.parse(payload.collectedAt) > now + 30_000)
    return reply(409, "取得日時が未来です");
  const nonceKey = "kit:nonce:" + nonce;
  if (await storage.get(nonceKey))
    return reply(409, "同じ署名要求は再利用できません");
  const digest = await candidateDigest(JSON.stringify(payload));
  const state = (await storage.get("kit:state")) || {};
  if (state.source && state.source !== payload.source)
    return reply(409, "取得元の切替には既存データとの対応確認が必要です");
  if (state.last?.runId === payload.runId && state.digest === digest)
    return importReceipt(storage, payload, true);
  if (
    state.last &&
    (payload.sequence <= state.last.sequence ||
      Date.parse(payload.collectedAt) < Date.parse(state.last.collectedAt) ||
      payload.runId === state.last.runId)
  )
    return reply(409, "古い取得結果または取得番号の競合です");
  const nonces = await storage.list({ prefix: "kit:nonce:", limit: 400 });
  for (const [key, expires] of nonces)
    if (expires < now) await storage.delete(key);
  await storage.put(nonceKey, now + 360_000);
  const last = {
    runId: payload.runId,
    sequence: payload.sequence,
    collectedAt: payload.collectedAt,
    range: payload.range,
    outcome: payload.outcome,
    errorCode: payload.errorCode,
    receivedAt: now,
    count: payload.assignments.length,
    unknownIdentity: payload.assignments.filter((row) => !row.identity).length,
    unresolvedIdentityCount: payload.verification?.unresolvedIdentityCount || 0,
  };
  // 通信・ページ欠落では前回の利用可能取得を残す。ID保留だけのv2は確認済み部分を利用する。
  // 空の取得も完了・削除の指示ではない。
  await storage.put("kit:state", {
    source: payload.source,
    last,
    digest,
    cache: kitSnapshotUsable(payload) ? payload : state.cache || null,
  });
  return importReceipt(storage, payload, false);
}
export async function kitView(env, storage, now = Date.now()) {
  const state = await storage.get("kit:state");
  const cache = state?.cache;
  const failure=await storage.get("kit:failure");
  const preview = kitRegistrationPreview(state, now);
  const config = await storage.get("automation:config");
  preview.registered = [];
  preview.recovery = [];
  if (config?.project) {
    const prefix = "automation:registration:" + config.project + ":";
    const records = await storage.list({ prefix, limit: 1001 });
    preview.historyLimited = records.size > 1000;
    const displayedIds = new Set();
    const recordedKeys = new Set();
    for (const row of cache?.assignments || []) {
      if (!row.identity) continue;
      const identity = row.identity;
      const id = await candidateDigest("kit:" + JSON.stringify([state.source, identity.termId, identity.courseId, identity.assignmentId]));
      const record = records.get(prefix + id);
      if (!record) continue;
      displayedIds.add(id);
      const key = JSON.stringify(identity);
      recordedKeys.add(key);
      const item = { key, id, title: row.title, formats:row.formats, formatCheckedAt:row.formatCheckedAt, course: row.course, deadline: row.deadline,
        registrationPhase: record.phase, checkedAt: record.lastCheckedAt || null };
      (record.phase === "confirmed" ? preview.registered : preview.recovery).push(item);
    }
    preview.candidates = preview.candidates.filter(row => !recordedKeys.has(row.key));
    preview.review = preview.review.filter(row => !recordedKeys.has(row.key));
    for (const record of [...records.values()].slice(0, 1000)) {
      if (displayedIds.has(record.candidateId) || !isKitRegistration(record)) continue;
      const item = historicalKitItem(record);
      (record.phase === "confirmed" ? preview.registered : preview.recovery).push(item);
    }
  }
  return {
    failure:failure?.source===env.KIT_IMPORT_SOURCE && failure?.at>(Date.parse(cache?.collectedAt)||0)
      ? {at:failure.at,stage:failure.stage}:null,
    configured: !!configured(env),
    identityVerified: env.KIT_IDENTITY_PROFILE === "native-v1",
    last: state?.last || null,
    lastSuccess: cache?.collectedAt || null,
    freshUntil: cache ? Date.parse(cache.collectedAt)+kitFreshMs : null,
    range: cache?.range || null,
    stale: !cache || now - Date.parse(cache.collectedAt) > kitFreshMs,
    restored: !!state?.restored,
    unknownIdentity: (cache?.assignments || []).filter((row) => !row.identity)
      .length,
    unresolvedIdentityCount:
      state?.last?.unresolvedIdentityCount ??
      cache?.verification?.unresolvedIdentityCount ??
      0,
    verifiedSubset: cache?.version === 2 && cache?.outcome === "partial",
    assignments: cache?.assignments || [],
    preview,
  };
}
