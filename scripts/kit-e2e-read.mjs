// Read-only local verification. Never print assignment content or authentication data.
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';

const entry = process.env.KIT_BASE_MCP_ENTRY;
const home = process.env.KIT_PORTAL_MCP_HOME;
const direct = process.argv.includes('--direct');
let client;
// A stuck browser/MCP must not indefinitely keep the VPN test running.
const watchdog = setTimeout(() => process.exit(1), 420_000);
try {
  if (!entry || !home || !process.env.LOCALAPPDATA) throw new Error('Configuration missing');
  const require = createRequire(entry);
  const { Client } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/index.js')));
  const { StdioClientTransport } = await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/stdio.js')));
  client = new Client({ name: 'kit-local-e2e', version: '1' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('./kit-mcp-server.mjs', import.meta.url))],
    env: { ...process.env }, stderr: 'ignore',
  }));
  const today = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const date = (offset) => new Date(today.getTime() + offset * 86400000).toISOString().slice(0, 10);
  const result = await client.callTool({ name: 'list_assignments', arguments: {
    from: date(-7), to: date(7), only_unsubmitted: false,
  } }, undefined, { timeout: 360_000 });
  if (result.isError) throw new Error('Read failed');
  const data = JSON.parse(result.content[0].text);
  if (!Array.isArray(data.assignments)) throw new Error('Invalid response');
  const summary = {
    connectionMode: direct ? 'direct' : 'vpn',
    from: date(-7), to: date(7), count: data.count,
    complete: data.complete === true, failedCourses: data.failedCourses,
    identified: data.assignments.filter((item) => item.identity).length,
    withDeadline: data.assignments.filter((item) => item.deadline).length,
    verifiedAt: new Date().toISOString(),
  };
  await writeFile(join(process.env.LOCALAPPDATA, 'personal-dashboard-kit', direct ? 'direct-e2e-assignments.json' : 'vpn-e2e-assignments.json'), JSON.stringify(summary), { mode: 0o600 });
  console.log(JSON.stringify(summary));
  if (!summary.complete || summary.failedCourses !== 0 || summary.count !== data.assignments.length || summary.identified !== summary.count) process.exitCode = 1;
} catch {
  console.error('KIT local assignment verification failed; no source content logged.');
  process.exitCode = 1;
} finally {
  await client?.close();
  clearTimeout(watchdog);
}
