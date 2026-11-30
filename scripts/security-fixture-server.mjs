// DAST専用。実サービス資格情報を使わず、ループバックだけで架空の本人セッションを提供する。
// public/やWorkerの依存グラフへ含めない。認可検証は別のWorker統合テストで行う。
import "./check-runtime.mjs";
import { createServer } from "node:http";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { ownerId } from "../src/github.js";
if (process.env.SECURITY_FIXTURE_ONLY !== "1")
  throw Error("SECURITY_FIXTURE_ONLY=1 is required");
const port = 9876,
  origin = `http://127.0.0.1:${port}`;
const assets = path.resolve("public");
const names = (await readdir("src")).filter(
  (name) => name.endsWith(".js") && name !== "worker.js",
);
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};
const app = new Miniflare(
  convertV4MiniflareOptions({
    modules: ["worker.js", ...names].map((name) => ({
      type: "ESModule",
      path: "src/" + name,
    })),
    modulesRoot: "src",
    compatibilityDate: "2026-11-10",
    durableObjects: { DASHBOARD: { className: "Dashboard", useSQLite: true } },
    bindings: {
      PUBLIC_ORIGIN: origin,
      GITHUB_CLIENT_ID: "fixture-only",
      GITHUB_CLIENT_SECRET: "fixture-only",
      PROJECT_CONFIG: JSON.stringify({
        projects: [
          {
            project: "fixture-project",
            mode: "production",
            title: "架空の試験Project",
          },
        ],
      }),
    },
    outboundService: async (request) => {
      const url = new URL(request.url);
      if (
        url.origin === "https://github.com" &&
        url.pathname === "/login/oauth/access_token"
      )
        return Response.json({
          scope: "project",
          access_token: "fixture-only",
        });
      if (url.origin === "https://api.github.com" && url.pathname === "/user")
        return Response.json({ node_id: ownerId });
      // 実APIへフォールバックしない。
      return Response.json(
        { error: "fixture upstream unavailable" },
        { status: 503 },
      );
    },
    serviceBindings: {
      ASSETS: async (request) => {
        const pathname = new URL(request.url).pathname;
        const relative =
          pathname === "/"
            ? "index.html"
            : pathname === "/privacy"
              ? "privacy.html"
              : decodeURIComponent(pathname.slice(1));
        const file = path.resolve(assets, relative);
        if (!file.startsWith(assets + path.sep))
          return new Response(null, { status: 404 });
        try {
          return new Response(await readFile(file), {
            headers: {
              "Content-Type": mime[path.extname(file)] || "text/plain",
            },
          });
        } catch {
          return new Response(null, { status: 404 });
        }
      },
    },
  }),
);
const start = await app.dispatchFetch(origin + "/auth/login", {
  redirect: "manual",
});
if (start.status !== 303) {
  await app.dispose();
  throw Error("Fixture login start failed: " + start.status + "");
}
const state = new URL(start.headers.get("location")).searchParams.get("state");
const callback = await app.dispatchFetch(
  origin + "/auth/callback?code=fixture&state=" + state,
  {
    redirect: "manual",
    headers: { Cookie: start.headers.get("set-cookie").split(";")[0] },
  },
);
if (callback.status !== 303) throw Error("Fixture login failed");
const cookie = callback.headers
  .getSetCookie()
  .find((value) => value.startsWith("__Host-dashboard_session="))
  .split(";")[0];
const server = createServer(async (request, response) => {
  try {
    if (request.headers.host !== `127.0.0.1:${port}`) {
      response.writeHead(403).end();
      return;
    }
    const url = new URL(request.url, origin);
    if (url.origin !== origin || url.pathname.startsWith("/auth/")) {
      response.writeHead(404).end();
      return;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 10 * 1024 * 1024) throw Error("Fixture request too large");
      chunks.push(chunk);
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(request.headers))
      if (
        typeof value === "string" &&
        !["host", "cookie", "connection", "content-length"].includes(key)
      )
        headers.set(key, value);
    headers.set("Cookie", cookie);
    const result = await app.dispatchFetch(url.href, {
      method: request.method,
      headers,
      redirect: "manual",
      ...(!["GET", "HEAD"].includes(request.method)
        ? { body: Buffer.concat(chunks) }
        : {}),
    });
    response.writeHead(
      result.status,
      Object.fromEntries(
        [...result.headers].filter(
          ([key]) =>
            !["set-cookie", "transfer-encoding", "content-length"].includes(
              key,
            ),
        ),
      ),
    );
    response.end(Buffer.from(await result.arrayBuffer()));
  } catch {
    response.writeHead(503).end("Fixture request failed");
  }
});
server.listen(port, "127.0.0.1", () =>
  console.log(
    "Synthetic authenticated fixture ready on loopback port 9876; no external service access.",
  ),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, async () => {
    server.close();
    await app.dispose();
    process.exit(0);
  });
