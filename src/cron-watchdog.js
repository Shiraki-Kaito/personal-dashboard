// Cron専用の完走記録。手動更新やAlarmはこの記録を更新しない。
export const cronHeartbeatKey = 'monitor:cron-heartbeat';
export const cronMaximumAgeMs = 150 * 60_000;

export async function trackCron(storage, action, now = Date.now) {
  const startedAt = now();
  const previous = await storage.get(cronHeartbeatKey) || {};
  await storage.put(cronHeartbeatKey, { ...previous, startedAt });
  await action();
  await storage.put(cronHeartbeatKey, { startedAt, completedAt: now() });
}

export function cronHealthy(record, now = Date.now()) {
  return Number.isSafeInteger(record?.completedAt) && record.completedAt > 0 &&
    record.completedAt <= now && now - record.completedAt <= cronMaximumAgeMs;
}

export async function cronWatchdog(request, env, storage, now = Date.now()) {
  const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
  const reply = (status, healthy = false) => new Response(JSON.stringify({ healthy }), { status, headers });
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.search) return reply(405);
  const key = env.CRON_WATCHDOG_KEY;
  const supplied = request.headers.get('Authorization') || '';
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) return reply(404);
  // 固定長ダイジェストを比較し、資格情報自体を返さない。
  const digest = async value => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  const [expected, actual] = await Promise.all([digest(`Bearer ${key}`), digest(supplied)]);
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected[i] ^ actual[i];
  if (difference) return reply(401);
  const healthy = cronHealthy(await storage.get(cronHeartbeatKey), now);
  return reply(healthy ? 200 : 503, healthy);
}


const lastAlarmCheckKey = "monitor:last-cron-alarm-check";
const retryInterval = 60 * 60_000;
export async function cronAlarmPlan(storage,now=Date.now()){
  const record=await storage.get(cronHeartbeatKey);
  const reference=record?.completedAt ?? record?.startedAt;
  if(!Number.isSafeInteger(reference)) return null;
  const checked=await storage.get(lastAlarmCheckKey);
  const threshold=reference > now ? now : reference+cronMaximumAgeMs+1;
  const nextAt=Number.isSafeInteger(checked) && checked<=now ? Math.max(threshold,checked+retryInterval) : threshold;
  return {nextAt, completedAt:record.completedAt ?? null, overdue:now>=threshold};
}

// 同じDO内で直列実行。通常Cronの成功を代記せず、停止中も通知待ちを処理する。
export async function checkCronAlarm(storage,notify,now=Date.now()){
  const plan=await cronAlarmPlan(storage,now);
  if(!plan || now<plan.nextAt)return false;
  await storage.put(lastAlarmCheckKey,now);
  await notify();
  return true;
}
