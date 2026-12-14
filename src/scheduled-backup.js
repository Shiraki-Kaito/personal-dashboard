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
const recoveryWindowMs = 12 * 60 * 60_000;
const dayMs = 86400000;
const retentionKey = "security:backup-retention";
const retentionEnabled = env => env.BACKUP_RETENTION_MODE==="trash-cron-v1";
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
      now - state.lastSuccess >= recoveryWindowMs ||
      state.lastSuccess > now,
    intervalHours: 6,
    maximumObjects,
    retentionEnabled:retentionEnabled(env),
    retention:await storage.get(retentionKey) || null,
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
      // 完全な一覧で上限ちょうどの場合だけ、通常Cronが保存前の整理を試せる。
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
        listed.objects.length > maximumObjects ||
        (listed.objects.length === maximumObjects && (manual || initialProbe || !retentionEnabled(env)))
      )
        throw Error("Backup retention review required");
      const contents = await snapshot(env, storage);
      const ciphertext = await sealScheduledBackup(
        contents,
        env.BACKUP_ENCRYPTION_KEY,
      );
      const pending = {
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
      if (listed.objects.length === maximumObjects) {
        // 暗号化とID予約が済んでから、前回の照合済みコピーを残して空きを確保する。
        if (!pending.documentCoverage || listed.objects.some(row=>row.key===pending.key))
          throw Error("New snapshot not ready");
        const removed = await applyRetention(env, storage, now, async()=>bucket, listed);
        if (!removed) throw Error("No safe retention candidate");
        const after = await bucket.list();
        const expected = new Set(listed.objects.map(row=>row.key));
        if (!expected.delete(removed) || after.truncated || after.objects.length !== maximumObjects-1 ||
            !after.objects.every(row=>expected.delete(row.key)) || expected.size)
          throw Error("Backup inventory changed");
        state.capacity = {...state.capacity,count:after.objects.length,remaining:1};
      }
      state.pending = pending;
      await storage.put(stateKey, state);
      try {
        await bucket.put(state.pending.key, ciphertext, state.pending.trigger);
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

// 日本時間の年月日と月曜始まりの週で集計。境界で保持週が切り替わる。
function retentionGroup(created,now){
  const age=now-created;
  const local=created+9*3600000;
  const date=new Date(local).toISOString();
  if(age<=7*dayMs)return null;
  if(age<=30*dayMs)return "day:"+date.slice(0,10);
  if(age<=90*dayMs)return "week:"+Math.floor((local+3*dayMs)/(7*dayMs));
  return "month:"+date.slice(0,7);
}
export function generationPlan(list, state, now) {
  if (list.truncated || state?.pending || !state?.lastObject?.key)
    throw new InputError("一覧または直近の保存照合が未完了です");
  const valid = list.objects.filter(f => f.managed && Number.isSafeInteger(f.created) &&
    f.created > 0 && f.created <= now && Number.isSafeInteger(f.bytes) && f.bytes > 0);
  if (!valid.some(f => f.key === state.lastObject.key))
    throw new InputError("直近の照合済みファイルが見つかりません");
  const days = new Set();
  const rows = valid.sort((a,b) => b.created-a.created).map(f => {
    const day = retentionGroup(f.created,now);
    const keep = f.key === state.lastObject.key || day===null || !days.has(day);
    days.add(day);
    return {created:f.created,bytes:f.bytes,keep,automatic:!keep && f.trigger==="cron" && !f.protected,url:"https://drive.google.com/open?id="+encodeURIComponent(f.key)};
  });
  return {rows,other:list.objects.length-rows.length,remaining:Math.max(0,maximumObjects-list.objects.length)};
}
export async function backupGenerations(env,storage) {
  const bucket = await createBackupDriveDestination(env,storage);
  const state = await storage.get(stateKey);
  if (state?.lastObject?.scope !== bucket.scope) throw new InputError("保存先の照合が必要です");
  return generationPlan(await bucket.list(),state,Date.now());
}


// 破壊的操作は承認後の専用設定に限定。毎回1件だけ処理し、応答喪失は再送しない。
export async function retainBackups(env,storage,now=Date.now(),destination=createBackupDriveDestination){
  return applyRetention(env,storage,now,destination);
}

async function applyRetention(env,storage,now,destination,fullList){
  if(!retentionEnabled(env) || env.SECURITY_LOCKDOWN==="true" || env.AUTOMATIC_BACKUP_ENABLED!=="true")return;
  const state=await storage.get(stateKey);
  const last=await storage.get(retentionKey);
  if(last?.pending || !state?.lastObject || state.pending || state.error || state.lastObject.trigger!=="cron" ||
    !Number.isFinite(state.lastSuccess) || now<state.lastSuccess ||
    last?.movedAt>now-intervalMs)return;
  const age=now-state.lastSuccess;
  // 満杯時は前回保存直後の「候補なし」を再評価する。復旧目標を過ぎたら本人確認を待つ。
  if(fullList ? age>=recoveryWindowMs : (age>intervalMs || last?.snapshotAt===state.lastSuccess))return;
  const bucket=await destination(env,storage);
  if(state.lastObject.scope!==bucket.scope)throw new InputError("保存先が変わりました");
  const list=fullList ?? await bucket.list();
  const plan=generationPlan(list,state,now);
  const target=plan.rows.filter(row=>row.automatic).at(-1);
  // 0件でもCronの判定を残す。同じ保存世代を毎時読み直さない。
  const audit={
    checkedAt:now,
    snapshotAt:state.lastSuccess,
    scanned:list.objects.length,
    eligible:plan.rows.filter(row=>row.automatic).length,
    movedAt:last?.movedAt ?? null,
    pending:false
  };
  if(!target){
    await storage.put(retentionKey,audit);
    return;
  }
  const latest=await downloadSavedBackup(env,storage,async()=>bucket);
  const copy=await openScheduledBackup(latest,env.BACKUP_ENCRYPTION_KEY);
  if(copy.version!==4 || !copy.documents)throw new InputError("新しい世代の復号・形式を確認できません");
  const id=new URL(target.url).searchParams.get("id");
  if(id===state.lastObject.key)throw new InputError("最終照合分は保護されています");
  const row=list.objects.find(item=>item.key===id);
  const old=await bucket.get(id);
  if(!row || old.size!==row.bytes)throw new InputError("対象世代に変更があります");
  await openScheduledBackup(await old.text(),env.BACKUP_ENCRYPTION_KEY);
  await storage.put(retentionKey,{...audit,pending:true});
  await bucket.trash(row);
  await storage.put(retentionKey,{...audit,movedAt:now});
  return id;
}
