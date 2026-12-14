import test from 'node:test';
import assert from 'node:assert/strict';
import { runRecoveryMaintenance } from '../src/recovery-maintenance.js';

function fixture() {
  const values = new Map();
  return {
    get: async key => structuredClone(values.get(key)),
    put: async (key, value) => values.set(key, structuredClone(value)),
    getCurrentBookmark: async () => 'fixture-bookmark',
  };
}
test('復旧地点の保存失敗でもバックアップを試行し、障害を記録する', async () => {
  const storage = fixture(), put = storage.put;
  storage.put = async (key, value) => {
    if (key === 'security:recoveryCheckpoint') throw Error('fixture storage failure');
    return put(key, value);
  };
  await runRecoveryMaintenance({AUTOMATIC_BACKUP_ENABLED:'true'}, storage);
  assert.ok((await storage.get('security:scheduledBackup')).lastAttempt);
  assert.equal((await storage.get('security:monitor')).alerts[0].kind, 'scheduled');
});
test('バックアップの認可不足でも復旧地点は保持される', async () => {
  const storage = fixture();
  await runRecoveryMaintenance({AUTOMATIC_BACKUP_ENABLED:'true'}, storage);
  assert.equal((await storage.get('security:recoveryCheckpoint')).bookmark, 'fixture-bookmark');
  assert.ok((await storage.get('security:scheduledBackup')).error);
});
test('保存枠警告は毎時重複せず、無効なバックアップでは通知しない', async () => {
  const storage = fixture(), now = Date.now();
  await storage.put('security:scheduledBackup', {lastAttempt:now,lastSuccess:now,capacity:{warning:true}});
  await runRecoveryMaintenance({AUTOMATIC_BACKUP_ENABLED:'false'}, storage);
  assert.equal(await storage.get('security:monitor'), undefined);
  await runRecoveryMaintenance({AUTOMATIC_BACKUP_ENABLED:'true'}, storage);
  await runRecoveryMaintenance({AUTOMATIC_BACKUP_ENABLED:'true'}, storage);
  const alerts = (await storage.get('security:monitor')).alerts;
  assert.deepEqual(alerts.map(item=>item.kind), ['backupCapacity']);
  assert.equal(alerts[0].attempts, 0);
});
test('直近の再試行で保存を省略しても12時間以上古いバックアップを検知する', async () => {
  const storage = fixture(), now = Date.now();
  await storage.put('security:scheduledBackup', {lastAttempt:now,lastSuccess:now-13*3600000});
  await runRecoveryMaintenance({AUTOMATIC_BACKUP_ENABLED:'true'}, storage);
  assert.equal((await storage.get('security:monitor')).alerts[0].kind, 'scheduled');
});
