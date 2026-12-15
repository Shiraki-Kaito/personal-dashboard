import {
  readFile,
  writeFile,
  rename,
  mkdir,
  open,
  unlink,
} from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { randomBytes, randomUUID } from "node:crypto";
import { validateKitEnvelope, kitInstant, kitDate } from "../src/kit-schema.js";
import { kitSignature } from "../src/kit-ingest.js";
import { candidateDigest } from "../src/task-registration.js";

// native-v1のIDと取得完了証跡だけを採用し、標準MCPの不足情報は補わない。
export function envelopeFromMcp(
  result,
  { source, sequence, from, to, now = Date.now() },
) {
  if (!kitDate(from) || !kitDate(to)) throw Error("取得期間が不正です");
  const stamp =
    new Date(now + 9 * 3_600_000).toISOString().slice(0, 19) + "+09:00";
  const base = {
    version: 1,
    source,
    runId: randomUUID(),
    sequence,
    collectedAt: stamp,
    range: { from, to },
    outcome: "failed",
    errorCode: "unknown",
    assignments: [],
  };
  if (result.isError) {
    const message = (result.content || [])
      .filter((item) => item.type === "text")
      .map((item) => item.text)
      .join(" ");
    const errorCode = /ログイン|login|session/i.test(message)
      ? "login"
      : /VPN|ポータルに届|network/i.test(message)
        ? "vpn"
        : /timeout|タイムアウト/i.test(message)
          ? "timeout"
          : "unknown";
    return validateKitEnvelope({ ...base, errorCode });
  }
  let data;
  try {
    data = JSON.parse(result.content.find((item) => item.type === "text").text);
  } catch {
    return validateKitEnvelope({ ...base, errorCode: "parse" });
  }
  if (
    !data ||
    !Array.isArray(data.assignments) ||
    data.assignments.length > 200 ||
    data.count !== data.assignments.length ||
    data.assignments.some((row) => !row || typeof row !== "object")
  )
    return validateKitEnvelope({ ...base, errorCode: "parse" });
  const assignments = data.assignments.map((row) => ({
    identity:
      data.identityProfile === "native-v1" ? (row.identity ?? null) : null,
    course: row.course,
    title: row.title,
    type: row.type,
    startsAt: kitInstant(row.startsAt) ? row.startsAt : null,
    deadline: kitInstant(row.deadline) ? row.deadline : null,
    state:
      /^(未提出|Not submitted)$/i.test(row.status || "") &&
      row.submitted === false
        ? "unsubmitted"
        : /^(提出済|提出済み|Submitted)$/i.test(row.status || "") &&
            row.submitted === true
          ? "submitted"
          : "unknown",
    statusText: row.status,
    ...(row.formatCheckedAt && row.identity && row.type === "レポート課題" ? {formats:row.formats,formatCheckedAt:row.formatCheckedAt} : {}),
  }));
  // countの一致は画面全ページを取得した証拠ではない。
  try {
    return validateKitEnvelope({
      ...base,
      outcome:
        data.identityProfile === "native-v1" && data.complete === true
          ? "complete"
          : "partial",
      errorCode:
        data.identityProfile === "native-v1" && data.complete === true
          ? "none"
          : "pagination",
      assignments,
    });
  } catch {
    // 構造変更や欠落は取得失敗として残し、古い成功状態のままにしない。
    return validateKitEnvelope({ ...base, errorCode: "parse" });
  }
}
async function collect(entry, from, to, baseEntry) {
  const require = createRequire(resolve(baseEntry || entry));
  const { Client } = await import(
    pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/index.js"))
  );
  const { StdioClientTransport } = await import(
    pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/stdio.js"))
  );
  const childEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("KIT_IMPORT_"),
    ),
  );
  const client = new Client({ name: "dashboard-kit-reader", version: "1.0.0" });
  if (baseEntry) childEnv.KIT_BASE_MCP_ENTRY = resolve(baseEntry);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve(entry)],
    env: childEnv,
    stderr: "ignore",
  });
  try {
    await client.connect(transport);
    // 提出済みも読み、消失からの完了推定を避ける。loginは自動実行しない。
    return await client.callTool(
      {
        name: "list_assignments",
        arguments: { from, to, only_unsubmitted: false },
      },
      undefined,
      { timeout: 360000 },
    );
  } finally {
    await client.close();
  }
}
export async function deliverKit(endpoint, key, payload, send = fetch) {
  const url = new URL(endpoint);
  if (
    url.protocol !== "https:" ||
    url.pathname !== "/api/kit/import" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error("取込URLが不正です");
  if (!/^[a-f0-9]{64}$/.test(key || ""))
    throw Error("署名鍵を安全な環境変数へ設定してください");
  const timestamp = String(Date.now()),
    nonce = randomBytes(16).toString("hex");
  const signature = await kitSignature(key, timestamp, nonce, payload);
  const response = await send(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      "Content-Type": "application/json",
      "X-Kit-Time": timestamp,
      "X-Kit-Nonce": nonce,
      "X-Kit-Signature": signature,
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok)
    throw Error(`取込拒否 HTTP ${response.status}。未送信記録を保持しました`);
  const result = await response.json();
  if (result.accepted !== true) throw Error("取込確認が不正です");
  if (
    payload.version === 2 &&
    (result.receipt?.runId !== payload.runId ||
      result.receipt?.sequence !== payload.sequence ||
      result.receipt?.payloadDigest !==
        (await candidateDigest(JSON.stringify(payload))) ||
      result.receipt?.assignmentCount !== payload.assignments.length ||
      result.receipt?.unresolvedIdentityCount !==
        payload.verification.unresolvedIdentityCount)
  )
    throw Error("取込内容の照合が一致しません。未送信記録を保持しました");
  return result;
}
async function main() {
  const args = process.argv.slice(2),
    configPath = args[0];
  if (!configPath) throw Error("ローカル設定JSONのパスを指定してください");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  const statePath = resolve(
    config.statePath || ".security-tools/kit-collector/state.json",
  );
  await mkdir(dirname(statePath), { recursive: true });
  const lock = await open(statePath + ".lock", "wx", 0o600).catch(() => {
    throw Error("別の取得が実行中、または前回のロックが残っています");
  });
  const save = async (state) => {
    await writeFile(statePath + ".tmp", JSON.stringify(state), { mode: 0o600 });
    await rename(statePath + ".tmp", statePath);
  };
  try {
    let state = { sequence: 0, pending: null };
    try {
      state = JSON.parse(await readFile(statePath, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw Error("取得台帳を読み取れません");
    }
    if (!Number.isSafeInteger(state.sequence) || state.sequence < 0)
      throw Error("取得台帳が不正です");
    if (!state.pending) {
      const now = Date.now();
      const from = config.from,
        to = config.to;
      let result;
      try {
        result = config.fixture
          ? JSON.parse(await readFile(config.fixture, "utf8"))
          : await collect(config.mcpEntry, from, to, config.baseMcpEntry);
      } catch {
        result = { isError: true };
      }
      state.fixture = !!config.fixture;
      state.pending = envelopeFromMcp(result, {
        source: config.source,
        sequence: state.sequence + 1,
        from,
        to,
        now,
      });
      await save(state);
    }
    validateKitEnvelope(state.pending);
    if (args.includes("--send")) {
      if (config.fixture || state.fixture)
        throw Error("架空データの送信はできません");
      await deliverKit(
        process.env.KIT_IMPORT_ENDPOINT,
        process.env.KIT_IMPORT_KEY,
        state.pending,
      );
      state = { sequence: state.pending.sequence, pending: null };
      await save(state);
      console.log("KIT取得状態の受領を確認しました");
    } else
      console.log(
        `送信なし：${state.pending.outcome} / ${state.pending.assignments.length}件。未送信記録を保持しました`,
      );
  } finally {
    await lock.close();
    await unlink(statePath + ".lock");
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main().catch(() => {
    console.error(
      "KIT取得ジョブを完了できません。設定・VPN・ログイン・取込状態を確認してください。秘密値はログに出しません。",
    );
    process.exitCode = 1;
  });
