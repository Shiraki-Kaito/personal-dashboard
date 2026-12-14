// 保存資格情報は親PowerShellの非公開パイプからだけ受け取る。
import { readFile, writeFile, mkdir, open } from "node:fs/promises";
import { resolve, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

export async function loginOnce(
  session,
  credentials,
  state,
  loginUrl,
  looksLoggedIn,
) {
  if (await session.isLoggedIn()) return "already-authenticated";
  if (await state.blocked()) return "manual-required";
  const ctx = await session.launch(false);
  const page = await ctx.newPage();
  try {
    await session.goto(page, loginUrl);
    const valid = await page.evaluate(() => {
      const f = document.querySelector(
        'form[action="/portal/student/inKITP0000001Login"]',
      );
      return (
        location.origin === "https://navi.mars.kanazawa-it.ac.jp" &&
        location.pathname === "/portal/student" &&
        f?.method === "post" &&
        f.querySelectorAll('input[name="uid"]').length === 1 &&
        f.querySelectorAll('input[name="pw"][type="password"]').length === 1 &&
        !!f.querySelector("#StudentLoginBtn")
      );
    });
    if (!valid) return "manual-required";
    // 応答不明・プロセス終了でも次回のパスワード再送を止める。
    await state.block();
    const secret = await credentials();
    if (
      !secret ||
      typeof secret.username !== "string" ||
      !secret.username ||
      typeof secret.password !== "string" ||
      !secret.password
    )
      return "manual-required";
    await page.locator('input[name="uid"]').fill(secret.username);
    await page.locator('input[name="pw"]').fill(secret.password);
    secret.password = "";
    await page.locator("#StudentLoginBtn").click();
    await page.waitForURL(
      (url) =>
        url.origin === new URL(loginUrl).origin &&
        url.pathname.startsWith("/portal/student/") &&
        !url.pathname.includes("Login"),
      { timeout: 30000 },
    );
    if (!looksLoggedIn(await page.content())) return "manual-required";
    await session.saveCookies();
    await state.clear();
    return "authenticated";
  } catch {
    return "manual-required";
  } finally {
    await page.close();
  }
}

async function main() {
  if (process.platform !== "win32") throw Error("unsupported");
  const entry = process.env.KIT_BASE_MCP_ENTRY;
  const root = process.env.KIT_PORTAL_MCP_HOME;
  if (!entry || !root) throw Error("configuration");
  const { PortalSession, PORTAL_LOGIN } = await import(
    pathToFileURL(join(dirname(resolve(entry)), "browser.js"))
  );
  const { looksLoggedIn } = await import(
    pathToFileURL(join(dirname(resolve(entry)), "parse.js"))
  );
  await mkdir(root, { recursive: true });
  const lock = await open(join(root, "auto-login.lock"), "wx");
  const { unlink } = await import("node:fs/promises");
  const marker = join(root, "login-blocked");
  const session = new PortalSession();
  try {
    const state = {
      blocked: async () => {
        try {
          await readFile(marker);
          return true;
        } catch (e) {
          if (e.code === "ENOENT") return false;
          throw e;
        }
      },
      block: () => writeFile(marker, "manual verification required"),
      clear: () => unlink(marker),
    };
    const credentials = async () => {
      let input = "";
      for await (const part of process.stdin) {
        input += part.toString("utf8");
        if (input.length > 16384) throw Error("limit");
      }
      return JSON.parse(input);
    };
    console.log(
      await loginOnce(session, credentials, state, PORTAL_LOGIN, looksLoggedIn),
    );
  } finally {
    await session.close();
    await lock.close();
    await unlink(join(root, "auto-login.lock"));
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main().catch(() => {
    console.error(
      "KIT login stopped; check VPN, configuration or manual authentication.",
    );
    process.exitCode = 1;
  });
