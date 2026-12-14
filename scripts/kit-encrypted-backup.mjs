import { open, writeFile, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  encryptBackup,
  decryptBackup,
  maximumEncryptedBytes,
} from "../public/backup-crypto.js";
import { parseLocalState, maximumStateBytes } from "./kit-local-storage.mjs";
import {
  restorationPlan,
  restoreWithReport,
} from "./kit-local-maintenance.mjs";

const purpose = "kit-local-snapshot";
export async function sealKitSnapshot(text, passphrase) {
  const state = parseLocalState(text);
  return encryptBackup(
    JSON.stringify({ purpose, version: 1, state }),
    passphrase,
  );
}
export async function openKitSnapshot(envelope, passphrase) {
  const value = JSON.parse(await decryptBackup(envelope, passphrase));
  if (
    value?.purpose !== purpose ||
    value.version !== 1 ||
    Object.keys(value).some((k) => !["purpose", "version", "state"].includes(k))
  )
    throw Error("purpose");
  const text = JSON.stringify(value.state);
  parseLocalState(text);
  return text;
}
// Bound reads even when the input file grows concurrently.
export async function readBounded(file, maximumBytes) {
  const handle = await open(file, "r");
  try {
    const bytes = Buffer.alloc(maximumBytes + 1);
    let length = 0;
    while (length < bytes.length) {
      const result = await handle.read(
        bytes,
        length,
        bytes.length - length,
        null,
      );
      if (!result.bytesRead) break;
      length += result.bytesRead;
    }
    if (length > maximumBytes) throw Error("capacity");
    return new TextDecoder("utf-8", { fatal: true })
      .decode(bytes.subarray(0, length))
      .replace(/^\uFEFF/, "");
  } finally {
    await handle.close();
  }
}

export async function exportKitSnapshot(stateFile, destination, passphrase) {
  const text = await readBounded(stateFile, maximumStateBytes);
  const envelope = await sealKitSnapshot(text, passphrase);
  await writeFile(destination, JSON.stringify(envelope), {
    flag: "wx",
    mode: 0o600,
  });
  const verified = await openKitSnapshot(
    JSON.parse(await readBounded(destination, maximumEncryptedBytes)),
    passphrase,
  );
  if (verified !== JSON.stringify(parseLocalState(text)))
    throw Error("readback");
  return {
    verified: true,
    count: Object.keys(parseLocalState(verified).items).length,
  };
}

async function main() {
  await import("./check-runtime.mjs");
  const [action, file, confirmation, ...extra] = process.argv.slice(2);
  if (
    !["export", "verify", "restore-preview", "restore"].includes(action) ||
    !file ||
    extra.length ||
    process.stdin.isTTY ||
    (action === "restore"
      ? !/^[a-f0-9]{64}$/.test(confirmation || "")
      : confirmation !== undefined)
  )
    throw Error("arguments");
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const part of process.stdin) {
    input += part;
    if (input.length > 8192) throw Error("input");
  }
  const { passphrase } = JSON.parse(input.replace(/^\uFEFF/, ""));
  input = "";
  const root = join(process.env.LOCALAPPDATA, "personal-dashboard-kit");
  const stateFile = join(root, "direct-poll-state.json");
  let lock;
  try {
    // Verification is read-only; export/restore use the same lock as collection.
    if (action !== "verify")
      lock = await open(join(root, "direct-poll.lock"), "wx", 0o600);
    if (action === "export") {
      console.log(
        JSON.stringify(await exportKitSnapshot(stateFile, file, passphrase)),
      );
      return;
    }
    const backup = await openKitSnapshot(
      JSON.parse(await readBounded(file, maximumEncryptedBytes)),
      passphrase,
    );
    if (action === "verify")
      console.log(
        JSON.stringify({
          verified: true,
          count: Object.keys(parseLocalState(backup).items).length,
          plaintextSaved: false,
        }),
      );
    else if (action === "restore-preview")
      console.log(
        JSON.stringify(
          restorationPlan(
            await readBounded(stateFile, maximumStateBytes),
            backup,
          ),
        ),
      );
    else {
      const result = await restoreWithReport(stateFile, backup, confirmation);
      console.log(JSON.stringify(result));
      if (!result.reportUpdated) process.exitCode = 1;
    }
  } finally {
    if (lock) {
      await lock.close();
      await unlink(join(root, "direct-poll.lock"));
    }
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main().catch(() => {
    console.error(
      "KIT encrypted backup failed. Check passphrase, format, capacity and active collection. Export never overwrites a destination; restore requires an unchanged preview.",
    );
    process.exitCode = 1;
  });
