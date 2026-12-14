import test from 'node:test';
import assert from 'node:assert/strict';
import { cronHeartbeatKey, cronMaximumAgeMs, cronHealthy, trackCron, cronWatchdog } from '../src/cron-watchdog.js';
const memory = () => { const values = new Map(); return { get: async key => values.get(key), put: async (key, value) => values.set(key, value) }; };
test('Cron完走だけが成功時刻を進め、例外時は以前の完走時刻を保持', async () => {
  const storage = memory();
  await trackCron(storage, async () => {}, () => 100);
  await assert.rejects(trackCron(storage, async () => { throw Error('fixture'); }, () => 200));
  assert.deepEqual(await storage.get(cronHeartbeatKey), { startedAt: 200, completedAt: 100 });
});
test('初回未実行・古い完走・未来時刻は正常にしない', () => {
  assert.equal(cronHealthy(null, 100), false);
  assert.equal(cronHealthy({ completedAt: 100 }, 99), false);
  assert.equal(cronHealthy({ completedAt: 100 }, 100 + cronMaximumAgeMs), true);
  assert.equal(cronHealthy({ completedAt: 100 }, 101 + cronMaximumAgeMs), false);
});
test('専用資格情報は最小状態だけを読み、無認可と変更操作を拒否', async () => {
  const storage = memory(), env = { CRON_WATCHDOG_KEY: 'a'.repeat(64) };
  let reads = 0;
  const guarded = { get: async key => { reads++; assert.equal(key, cronHeartbeatKey); return storage.get(key); } };
  const req = (token = '', method = 'GET', query = '') => new Request(`https://dashboard.test/api/cron-watchdog${query}`, { method, headers: { Authorization: token } });
  assert.equal((await cronWatchdog(req(), env, guarded)).status, 401);
  assert.equal((await cronWatchdog(req('Bearer '+env.CRON_WATCHDOG_KEY, 'POST'), env, guarded)).status, 405);
  assert.equal(reads, 0);
  assert.equal((await cronWatchdog(req(), {}, guarded)).status, 404);
  assert.equal((await cronWatchdog(req('Bearer '+env.CRON_WATCHDOG_KEY), env, guarded, 100)).status, 503);
  await storage.put(cronHeartbeatKey, { completedAt: 100 });
  const response = await cronWatchdog(req('Bearer '+env.CRON_WATCHDOG_KEY), env, guarded, 101);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { healthy: true });
});


import {checkCronAlarm,cronAlarmPlan} from "../src/cron-watchdog.js";
import {nextAlarmAt} from "../src/scheduler.js";
test("PCなしの停止判定で早いジョブを妨げず、同時刻の再通知を防ぐ",async()=>{
 const s=memory(),now=1000,at=now+cronMaximumAgeMs+1;
 await trackCron(s,async()=>{},()=>now);
 assert.equal(await nextAlarmAt(s,now),at);
 await s.put("drive:job",{nextBatchAt:now+500});
 assert.equal(await nextAlarmAt(s,now),now+500);
 let calls=0;
 const alert=async()=>{calls++};
 for(const t of [at-1,at,at+1])await checkCronAlarm(s,alert,t);
 assert.equal(calls,1);
 assert.equal((await cronAlarmPlan(s,at+1)).overdue,true);
 await trackCron(s,async()=>{},()=>at+2);
 assert.equal((await cronAlarmPlan(s,at+3)).overdue,false);
 assert.equal(await checkCronAlarm(s,alert,at+3600000),false);
});
