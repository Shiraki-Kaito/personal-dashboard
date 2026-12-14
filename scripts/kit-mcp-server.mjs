// インストール済みMCPの認証・ブラウザー管理を再利用する拡張stdioサーバー。
import { createRequire } from "node:module";
import { dirname, resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { fetchAssignmentsWithIdentity } from "./kit-mcp-assignments.mjs";

const entry = process.env.KIT_BASE_MCP_ENTRY;
if (!entry)
  throw Error("KIT_BASE_MCP_ENTRYへ既存MCPのdist/index.jsを設定してください");
const require = createRequire(resolve(entry));
const load = (name) => import(pathToFileURL(require.resolve(name)));
const [
  { McpServer },
  { StdioServerTransport },
  { z },
  { PortalSession, PORTAL_NAVI },
] = await Promise.all([
  load("@modelcontextprotocol/sdk/server/mcp.js"),
  load("@modelcontextprotocol/sdk/server/stdio.js"),
  load("zod"),
  import(pathToFileURL(join(dirname(resolve(entry)), "browser.js"))),
]);
const session = new PortalSession();
const server = new McpServer({
  name: "dashboard-kit-identity",
  version: "0.1.0",
});
const guarded = (fn) =>
  session.run(async () => {
    try {
      return { content: [{ type: "text", text: JSON.stringify(await fn()) }] };
    } catch (error) {
      const code = /ログイン/.test(error.message)
        ? "login"
        : /ポータルに届|VPN/.test(error.message)
          ? "vpn"
          : /timeout|Timeout/.test(error.message)
            ? "timeout"
            : "parse";
      return {
        isError: true,
        content: [
          { type: "text", text: `${code}:${error.kitStage || "session"}` },
        ],
      };
    }
  });
server.registerTool(
  "login_status",
  { description: "専用MCPのログイン状態を確認", inputSchema: {} },
  () => guarded(async () => ({ loggedIn: await session.isLoggedIn() })),
);
server.registerTool(
  "login",
  {
    description: "本人操作で大学へログイン。パスワードは受け取らない",
    inputSchema: { timeout_sec: z.number().int().min(30).max(300).optional() },
  },
  ({ timeout_sec }) => guarded(() => session.login(timeout_sec || 300)),
);
server.registerTool(
  "list_assignments",
  {
    description:
      "課題一覧と授業を直列に読み、確認できた固有IDを返す。提出・回答は行わない。",
    inputSchema: {
      from: z
        .string()
        .regex(/^20\d\d-\d\d-\d\d$/)
        .optional(),
      to: z
        .string()
        .regex(/^20\d\d-\d\d-\d\d$/)
        .optional(),
      only_unsubmitted: z.boolean().optional(),
    },
  },
  ({ from, to, only_unsubmitted }) =>
    guarded(async () => {
      const result = await fetchAssignmentsWithIdentity(session, PORTAL_NAVI, {
        from,
        to,
      });
      // 絞込み済み一覧を完全取得と誤認させない。
      if (only_unsubmitted) {
        result.assignments = result.assignments.filter((row) => !row.submitted);
        result.count = result.assignments.length;
        result.complete = false;
      }
      return result;
    }),
);
await server.connect(new StdioServerTransport());
