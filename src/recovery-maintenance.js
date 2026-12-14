import { captureRecoveryCheckpoint, recoveryCheckpointView } from './recovery-checkpoint.js';
import { runScheduledBackup, scheduledBackupView } from './scheduled-backup.js';
import { recordMonitorSignal } from './security-monitor.js';

// 独立した復旧手段を順に試し、一方の保存層障害で他方を省略しない。
export async function runRecoveryMaintenance(env, storage) {
  let failed = false;
  try {
    await captureRecoveryCheckpoint(storage);
    const checkpoint = await recoveryCheckpointView(storage);
    failed = !!checkpoint.error || checkpoint.stale;
  } catch { failed = true; }
  try {
    await runScheduledBackup(env, storage);
    const backup = await scheduledBackupView(env, storage);
    if (backup.enabled && (backup.error || backup.stale)) failed = true;
    if (backup.enabled && backup.capacity?.warning)
      await recordMonitorSignal(storage, 'backupCapacity');
  } catch { failed = true; }
  if (failed) await recordMonitorSignal(storage, 'scheduled');
}
