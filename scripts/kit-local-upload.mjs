import { readFile, writeFile, rename, open, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseLocalState } from "./kit-local-storage.mjs";
import { envelopeFromLocal } from "./kit-local-envelope.mjs";
import { deliverKit } from "./kit-collector.mjs";
import { validateKitEnvelope } from "../src/kit-schema.js";

export const kitImportOrigin = "https://personal-dashboard.kait0.workers.dev";
export const kitImportSource = "kit-pc-owner-v1";
const retryDelaysMs = [0, 2000, 10000];
const json = async (file) =>
  JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, ""));
async function save(file, state) {
  await writeFile(file + ".tmp", JSON.stringify(state), { mode: 0o600 });
  await rename(file + ".tmp", file);
}
// 呼び出し元が送信ロックを保持する。応答不明時はpendingを変更しない。
export async function sendLocalOutbox(file, key, send = deliverKit) {
  const state = await json(file);
  if (!state.pending || state.pending.source !== kitImportSource)
    throw Error("No pending snapshot");
  validateKitEnvelope(state.pending);
  const result = await send(
    kitImportOrigin + "/api/kit/import",
    key,
    state.pending,
  );
  await save(file, {
    sequence: state.pending.sequence,
    pending: null,
    lastReceipt: result.receipt,
    confirmedAt: new Date().toISOString(),
    collectedAt: state.pending.collectedAt,
  });
  return {
    accepted: result.accepted,
    duplicate: result.duplicate,
    receipt: result.receipt,
  };
}
// 取得処理とは別の履歴。結果不明は同じpayloadのまま上限付きで照合再送する。
export async function automaticUpload(root, key, {
  send = deliverKit, wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  prepare = async (sequence) => envelopeFromLocal(
    parseLocalState(await readFile(join(root, "direct-poll-state.json"), "utf8")),
    await json(join(root, "direct-job-result.json")),
    { source: kitImportSource, sequence }),
} = {}) {
  const file = join(root, "import-outbox.json");
  let outbox;
  try { outbox = await json(file); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    outbox = { sequence: 0, pending: null };
  }
  if (!Number.isSafeInteger(outbox.sequence) || outbox.sequence < 0) throw Error("Sequence");
  let attempts = 0, delivered = 0, duplicate = false, duplicateReceipts = 0;
  const transmit = async () => {
    for (const delay of retryDelaysMs) {
      if (delay) await wait(delay);
      attempts++;
      try {
        const result = await sendLocalOutbox(file, key, send);
        delivered++;
        duplicate = result.duplicate;
        if (duplicate) duplicateReceipts++;
        return;
      } catch (error) {
        if (delay === retryDelaysMs.at(-1)) throw error;
      }
    }
  };
  try {
    if (outbox.pending) {
      await transmit();
      outbox = await json(file);
    }
    // 前回の結果不明を解消してから最新の取得を準備する。取得失敗は新規送信しない。
    const pending = await prepare(outbox.sequence + 1);
    validateKitEnvelope(pending);
    if (outbox.collectedAt !== pending.collectedAt) {
      await save(file, { ...outbox, pending });
      await transmit();
    }
    const result = { at: new Date().toISOString(), ok: true, attempts, delivered, duplicate, duplicateReceipts };
    await save(join(root, "import-job-result.json"), result);
    return result;
  } catch (error) {
    await save(join(root, "import-job-result.json"), {
      at: new Date().toISOString(), ok: false, attempts, delivered,
      error: "transfer-or-collection-unconfirmed",
    });
    throw error;
  }
}
export async function uploadWithStatus(root,key,send=deliverKit){
  try {
    return await automaticUpload(root,key,{send});
  } catch(error) {
    const job=await json(join(root,"direct-job-result.json"));
    const reason=process.env.KIT_CONNECTION_REASON;
    const stage=job.ok?"upload":job.stage==="network" && ["dns","tls","timeout","http"].includes(reason)
      ? reason : job.stage;
    try {
      await send(kitImportOrigin+"/api/kit/import",key,{
        kind:"kit-failure",source:kitImportSource,stage,at:Date.parse(job.at)
      });
    } catch {
      throw Error("KIT collection and status reporting unconfirmed");
    }
    throw error;
  }
}
async function main() {
  const action = process.argv[2];
  if (!["prepare", "send", "auto"].includes(action) || process.argv.length !== 3)
    throw Error("Action");
  const root = join(process.env.LOCALAPPDATA, "personal-dashboard-kit");
  const file = join(root, "import-outbox.json");
  const lock = await open(file + ".lock", "wx", 0o600);
  try {
    if (action === "prepare") {
      let outbox = { sequence: 0, pending: null };
      try {
        outbox = await json(file);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      if (!Number.isSafeInteger(outbox.sequence) || outbox.sequence < 0)
        throw Error("Sequence");
      if (!outbox.pending) {
        const state = parseLocalState(
          await readFile(join(root, "direct-poll-state.json"), "utf8"),
        );
        const job = await json(join(root, "direct-job-result.json"));
        const pending = envelopeFromLocal(state, job, {
          source: kitImportSource,
          sequence: outbox.sequence + 1,
        });
        outbox = { ...outbox, pending };
        await save(file, outbox);
      }
      validateKitEnvelope(outbox.pending);
      console.log(
        JSON.stringify({
          sent: false,
          count: outbox.pending.assignments.length,
          pendingIdentityCount:
            outbox.pending.verification.unresolvedIdentityCount,
        }),
      );
    } else {
      if (process.stdin.isTTY) throw Error("Protected input required");
      let key = "";
      for await (const part of process.stdin) {
        key += part;
        if (key.length > 128) throw Error("Input");
      }
      try {
        console.log(JSON.stringify(action === "auto"
          ? await uploadWithStatus(root, key.trim())
          : await sendLocalOutbox(file, key.trim())));
      } finally {
        key = "";
      }
    }
  } finally {
    await lock.close();
    await unlink(file + ".lock");
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main().catch(() => {
    console.error(
      "KIT transfer stopped; inspect local state. No secret values logged.",
    );
    process.exitCode = 1;
  });
