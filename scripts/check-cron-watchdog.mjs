import { pathToFileURL } from 'node:url';

// URLは固定し、認証ヘッダーをリダイレクト先へ転送しない。
export async function checkCronWatchdog(key, send = fetch) {
  if (!/^[a-f0-9]{64}$/.test(key || '')) return { ok: false, reason: 'configuration' };
  try {
    const response = await send('https://personal-dashboard.kait0.workers.dev/api/cron-watchdog', {
      headers: { Authorization: `Bearer ${key}` },
      redirect: 'error', signal: AbortSignal.timeout(20_000),
    });
    if (response.status !== 200) return { ok: false, reason: 'unhealthy-or-unavailable' };
    // 正常応答は小さな固定スキーマ。HTMLログイン画面や巨大本文を正常扱いしない。
    if (!response.headers.get('content-type')?.startsWith('application/json')) return { ok: false, reason: 'invalid-response' };
    const reader = response.body.getReader();
    let text = '', bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 128) return { ok: false, reason: 'invalid-response' };
        text += new TextDecoder().decode(value);
      }
    } finally { await reader.cancel(); }
    const result = JSON.parse(text);
    return result?.healthy === true && Object.keys(result).length === 1
      ? { ok: true, reason: 'healthy' } : { ok: false, reason: 'invalid-response' };
  } catch { return { ok: false, reason: 'unreachable-or-invalid-response' }; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await checkCronWatchdog(process.env.CRON_WATCHDOG_KEY);
  // 外部レスポンス・例外原文・秘密値を出力しない。
  console.log(`Cron watchdog: ${result.reason}`);
  process.exitCode = result.ok ? 0 : 1;
}
