import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCronWatchdog } from '../scripts/check-cron-watchdog.mjs';
const key = 'b'.repeat(64);
test('独立監視は認証済み最小応答だけを正常とする', async () => {
  const result = await checkCronWatchdog(key, async (url, options) => {
    assert.equal(new URL(url).pathname, '/api/cron-watchdog');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, `Bearer ${key}`);
    return Response.json({ healthy: true });
  });
  assert.equal(result.ok, true);
});
test('停止・認証失敗・通信失敗・ログインHTML・不正本文を検知し原文を漏らさない', async () => {
  for (const response of [new Response('private', { status: 503 }), new Response('private', { status: 401 }),
    new Response('<html>login</html>'), Response.json({ healthy: false }), Response.json({ healthy: true, private: 'data' }),
    new Response('x'.repeat(129), { headers: { 'content-type': 'application/json' } })]) {
    const result = await checkCronWatchdog(key, async () => response);
    assert.equal(result.ok, false);
    assert.equal(JSON.stringify(result).includes('private'), false);
  }
  assert.equal((await checkCronWatchdog(key, async () => { throw Error('secret'); })).ok, false);
  assert.equal((await checkCronWatchdog('', async () => { throw Error('must not call'); })).reason, 'configuration');
});
