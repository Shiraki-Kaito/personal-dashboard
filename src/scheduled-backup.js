import {
  createBackupDriveDestination,
  backupFolderView,
} from "./backup-drive.js";
import { backupDriveStatus } from "./backup-drive-auth.js";
import { createBackup } from "./backup.js";
import { InputError } from "./sync.js";

const stateKey = "security:scheduledBackup";
const probeKey = "security:backupCronProbe";
const minimumManualIntervalMs = 60_000;
const intervalMs = 6 * 60 * 60_000;
const cronSlotMs = 60 * 60_000;
const retryMs = 60 * 60_000;
const maximumObjects = 120;
// 通常の6時間間隔で約6日分の余裕。手動保存もあるため日数保証には使わない。
const capacityWarningObjects = 96;
const maximumBytes = 12 * 1024 * 1024;
const encoder = new TextEncoder();
const aad = encoder.encode("personal-dashboard-scheduled-backup:1");
function nextBackupAt(state) {
  if (!Number.isFinite(state?.lastSuccess)) return null;
  const trigger = state.lastObject?.trigger;
  // 毎時Cronの実処理が数秒早まっても、6回目を7回目へ繰り越さない。
  // RPOは引き続き実際の内容取得時刻(lastSuccess)で判定する。
  const origin =
    trigger === "cron" || trigger === "cron-verification"
      ? Math.floor(state.lastSuccess / cronSlotMs) * cronSlotMs
      : state.lastSuccess;
  return origin + intervalMs;
}
const encode = (bytes) => {
  let result = "";
  for (let i = 0; i < bytes.length; i += 8192)
    result += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(result);
};
const decode = (value) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
const digest = async (value) =>
  encode(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", encoder.encode(value)),
    ),
  );
async function encryptionKey(secret, usage) {
  if (typeof secret !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(secret))
    throw Error("Backup key unavailable");
  const bytes = decode(secret);
  if (bytes.length !== 32) throw Error("Backup key unavailable");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [usage]);
}
export async function sealScheduledBackup(value, secret) {
  const plaintext = encoder.encode(JSON.stringify(value));
  if (plaintext.length > 8 * 1024 * 1024) throw Error("Backup size exceeded");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    await encryptionKey(secret, "encrypt"),
    plaintext,
  );
  return JSON.stringify({
    format: "personal-dashboard-scheduled-backup",
    version: 1,
    iv: encode(iv),
    ciphertext: encode(new Uint8Array(ciphertext)),
  });
}
// 復旧ツール/試験向け。HTTPで秘密鍵を受け取る経路は追加しない。
export async function openScheduledBackup(text, secret) {
  if (typeof text !== "string" || encoder.encode(text).length > maximumBytes)
    throw Error("Invalid backup");
  const value = JSON.parse(text);
  if (
    value.format !== "personal-dashboard-scheduled-backup" ||
    value.version !== 1 ||
    typeof value.iv !== "string" ||
    !/^[A-Za-z0-9+/]{16}$/.test(value.iv) ||
    typeof value.ciphertext !== "string" ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value.ciphertext)
  )
    throw Error("Invalid backup");
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: decode(value.iv), additionalData: aad },
    await encryptionKey(secret, "decrypt"),
    decode(value.ciphertext),
  );
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(plaintext),
  );
}
export async function scheduledBackupView(env, storage, now = Date.now()) {
  const state = await storage.get(stateKey);
  const eligibleAt = nextBackupAt(state);
  const drive = await backupDriveStatus(env, storage);
  const folder = await backupFolderView(storage);
  return {
    drive,
    folder,
    enabled: env.AUTOMATIC_BACKUP_ENABLED === "true",
    configured:
      drive.connected && !!folder?.ready && !!env.BACKUP_ENCRYPTION_KEY,
    lastAttempt: state?.lastAttempt ?? null,
    lastSuccess: state?.lastSuccess ?? null,
    lastSuccessTrigger: state?.lastObject?.trigger ?? null,
    documentCoverage: state?.lastObject?.documentCoverage ?? null,
    nextSaveAt:
      eligibleAt === null
        ? null
        : Math.ceil(eligibleAt / cronSlotMs) * cronSlotMs,
    error: state?.error || null,
    pending: !!state?.pending,
    downloadable: !!state?.lastObject,
    stale:
      !Number.isFinite(state?.lastSuccess) ||
      now - state.lastSuccess >= 12 * 60 * 60_000 ||
      state.lastSuccess > now,
    intervalHours: 6,
    maximumObjects,
    capacity: state?.capacity ?? null,
  };
}
export async function runScheduledBackup(
  env,
  storage,
  now = Date.now(),
  snapshot = createBackup,
  destination = createBackupDriveDestination,
  manual = false,
) {
  if (
    (!manual && env.AUTOMATIC_BACKUP_ENABLED !== "true") ||
    env.SECURITY_LOCKDOWN === "true"
  )
    return;
  let state = (await storage.get(stateKey)) || {};
  // 本人が承認した初回実Cron検証のみ。識別子を先に消費し、再デプロイで再実行しない。
  const probeId = env.BACKUP_CRON_PROBE_ID;
  const initialProbe =
    !manual &&
    typeof probeId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      probeId,
    ) &&
    (await storage.get(probeKey))?.id !== probeId;
  if (
    Number.isFinite(state.lastAttempt) &&
    state.lastAttempt <= now &&
    now - state.lastAttempt <
      (manual || initialProbe ? minimumManualIntervalMs : retryMs)
  )
    return;
  if (
    !manual &&
    !initialProbe &&
    !state.pending &&
    Number.isFinite(state.lastSuccess) &&
    state.lastSuccess <= now &&
    now < nextBackupAt(state)
  )
    return;
  if (initialProbe)
    await storage.put(probeKey, { id: probeId, consumedAt: now });
  state = { ...state, lastAttempt: now, error: null };
  await storage.put(stateKey, state);
  try {
    const bucket = await destination(env, storage);
    if (state.pending && state.pending.scope !== bucket.scope)
      throw Error("Backup destination changed");
    if (!state.pending) {
      // 既存コピーを勝手に消さない。上限到達時は保存を止めて本人に整理を求める。
      const listed = await bucket.list();
      if (Array.isArray(listed.objects)) {
        // 保存前に実際に照合した件数だけを記録する。取得失敗では前回値を保持する。
        state.capacity = {
          checkedAt: now,
          count: listed.objects.length,
          complete: !listed.truncated,
          remaining: listed.truncated ? null : Math.max(0, maximumObjects - listed.objects.length),
          warning: !!listed.truncated || listed.objects.length >= capacityWarningObjects,
        };
        await storage.put(stateKey, state);
      }
      if (
        listed.truncated ||
        !Array.isArray(listed.objects) ||
        listed.objects.length >= maximumObjects
      )
        throw Error("Backup retention review required");
      const contents = await snapshot(env, storage);
      const ciphertext = await sealScheduledBackup(
        contents,
        env.BACKUP_ENCRYPTION_KEY,
      );
      state.pending = {
        key: await bucket.reserve(),
        scope: bucket.scope,
        digest: await digest(ciphertext),
        capturedAt: now,
        documentCoverage: contents.version >= 4 ? { version: contents.version, noteDrafts: contents.documents.noteDrafts.records.length, progressReports: contents.documents.progressReports?.records.length || 0 } : null,
        trigger: manual
          ? "manual"
          : initialProbe
            ? "cron-verification"
            : "cron",
      };
      await storage.put(stateKey, state);
      try {
        await bucket.put(state.pending.key, ciphertext);
      } catch {
        /* 応答喪失でも同じキーを読み戻して判定する。 */
      }
    }
    const object = await bucket.get(state.pending.key);
    if (!object || object.size > maximumBytes)
      throw Error("Backup result unknown");
    const saved = await object.text();
    if (
      encoder.encode(saved).length > maximumBytes ||
      (await digest(saved)) !== state.pending.digest
    )
      throw Error("Backup verification failed");
    // 成功時刻ではなく、内容を取得した時刻をRPO判定に使う。
    await storage.put(stateKey, {
      lastAttempt: now,
      lastSuccess: state.pending.capturedAt,
      lastObject: state.pending,
      capacity: state.capacity ?? null,
      error: null,
    });
  } catch {
    await storage.put(stateKey, {
      ...state,
      error:
        "自動バックアップを確認できません。保存先・鍵・120件上限・結果未確認の記録を確認してください。",
    });
  }
}

// 自動保存の設定は変更しない。本人認可・Origin検査済みの操作だけから呼ぶ。
export async function saveBackupNow(env, storage) {
  await runScheduledBackup(
    env,
    storage,
    Date.now(),
    createBackup,
    createBackupDriveDestination,
    true,
  );
  return scheduledBackupView(env, storage);
}

export async function downloadSavedBackup(
  env,
  storage,
  destination = createBackupDriveDestination,
) {
  if (env.SECURITY_LOCKDOWN === "true") throw new InputError("一時停止中です");
  const record = (await storage.get(stateKey))?.lastObject;
  if (!record) throw new InputError("保存・照合済みのバックアップがありません");
  const drive = await destination(env, storage);
  if (record.scope !== drive.scope)
    throw new InputError("保存先が一致しません");
  const object = await drive.get(record.key);
  if (!object || object.size > maximumBytes)
    throw new InputError("バックアップを確認できません");
  const text = await object.text();
  if (
    encoder.encode(text).length > maximumBytes ||
    (await digest(text)) !== record.digest
  )
    throw new InputError("バックアップの照合に失敗しました");
  return text;
}

// 日本時間で直近7日を全件、以降は日ごとの最新と照合済み世代を保護。
export function generationPlan(list, state, now) {
  if (list.truncated || state?.pending || !state?.lastObject?.key)
    throw new InputError("一覧または直近の保存照合が未完了です");
  const valid = list.objects.filter(f => f.managed && Number.isSafeInteger(f.created) &&
    f.created > 0 && f.created <= now && Number.isSafeInteger(f.bytes) && f.bytes > 0);
  if (!valid.some(f => f.key === state.lastObject.key))
    throw new InputError("直近の照合済みファイルが見つかりません");
  const days = new Set();
  const rows = valid.sort((a,b) => b.created-a.created).map(f => {
    const day = new Date(f.created + 9*3600000).toISOString().slice(0,10);
    const keep = f.key === state.lastObject.key || now-f.created <= 7*86400000 || !days.has(day);
    days.add(day);
    return {created:f.created,bytes:f.bytes,keep,url:"https://drive.google.com/open?id="+encodeURIComponent(f.key)};
  });
  return {rows,other:list.objects.length-rows.length,remaining:Math.max(0,maximumObjects-list.objects.length)};
}
export async function backupGenerations(env,storage) {
  const bucket = await createBackupDriveDestination(env,storage);
  const state = await storage.get(stateKey);
  if (state?.lastObject?.scope !== bucket.scope) throw new InputError("保存先の照合が必要です");
  return generationPlan(await bucket.list(),state,Date.now());
}
