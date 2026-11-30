// PITRの確認記録。独立したバックアップや復旧訓練の成功とは扱わない。
const key = 'security:recoveryCheckpoint';
export const recoveryTargetMs = 12 * 60 * 60_000;
const retryIntervalMs = 60 * 60_000;

export async function captureRecoveryCheckpoint(storage, now = Date.now()) {
  const previous = await storage.get(key);
  if (previous?.lastAttempt <= now && now - previous.lastAttempt < retryIntervalMs) return;
  const state = { ...previous, lastAttempt: now, error: null };
  await storage.put(key, state);
  try {
    const bookmark = await storage.getCurrentBookmark();
    if (typeof bookmark !== 'string' || !bookmark || bookmark.length > 200) throw Error('Invalid checkpoint');
    await storage.put(key, { ...state, bookmark, lastSuccess: now });
  } catch {
    // 外部エラー原文は保存せず、最後に成功した復旧地点を保持する。
    await storage.put(key, { ...state, error: '復旧地点を確認できません。保存層の状態を確認してください。' });
  }
}

export async function recoveryCheckpointView(storage, now = Date.now()) {
  const state = await storage.get(key);
  const lastSuccess = Number.isFinite(state?.lastSuccess) ? state.lastSuccess : null;
  const age = lastSuccess === null ? null : now - lastSuccess;
  return {
    rpoHours: 12, rtoHours: 12,
    lastAttempt: state?.lastAttempt ?? null,
    lastSuccess,
    stale: age === null || age < 0 || age >= recoveryTargetMs,
    error: state?.error || null,
    message: '同じCloudflare保存層の復旧地点です。別保管バックアップの保存状況は上欄で確認できます。この地点の記録だけでは災害時の復旧完了を保証しません。',
  };
}
