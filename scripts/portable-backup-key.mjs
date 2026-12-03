// 鍵とパスフレーズは標準入力だけ。出力ファイルはパスフレーズで保護した鍵のみ。
import "./check-runtime.mjs";
import { open, writeFile } from "node:fs/promises";
import { encryptBackup, decryptBackup } from "../public/backup-crypto.js";
import { openScheduledBackup } from "../src/scheduled-backup.js";
import { assertBackupEnvelope } from "../public/backup-format.js";

const purpose = "personal-dashboard-recovery-key";
async function boundedRead(file, maximumBytes) {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(maximumBytes + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        total,
        buffer.length - total,
        null,
      );
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total > maximumBytes) throw Error();
    return buffer.subarray(0, total).toString("utf8");
  } finally {
    await handle.close();
  }
}
async function unlock(envelope, passphrase) {
  if (envelope?.format !== purpose || envelope.version !== 1) throw Error();
  const value = JSON.parse(await decryptBackup(envelope.encrypted, passphrase));
  if (
    value.purpose !== purpose ||
    !/^[A-Za-z0-9+/]{43}=$/.test(value.key) ||
    Buffer.from(value.key, "base64").length !== 32
  )
    throw Error();
  return value.key;
}
let stage = "arguments";
try {
  const [action, file, backupFile, ...extra] = process.argv.slice(2);
  if (
    !file ||
    extra.length ||
    !["export", "verify"].includes(action) ||
    process.stdin.isTTY
  )
    throw Error();
  let input = "";
  // パイプの分割位置が日本語の途中でも文字を壊さない。
  process.stdin.setEncoding("utf8");
  stage = "input";
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 8192) throw Error();
  }
  stage = "parse-input";
  // Windowsのパイプ実装が先頭に付けるUTF-8 BOMだけを許容する。
  const values = JSON.parse(input.replace(/^\uFEFF/, ""));
  input = "";
  stage = "validate-input";
  if (action === "export") {
    if (
      backupFile ||
      typeof values.key !== "string" ||
      !/^[A-Za-z0-9+/]{43}=$/.test(values.key)
    )
      throw Error();
    stage = "encrypt";
    const envelope = {
      format: purpose,
      version: 1,
      encrypted: await encryptBackup(
        JSON.stringify({ purpose, key: values.key }),
        values.passphrase,
      ),
    };
    stage = "write";
    await writeFile(file, JSON.stringify(envelope), {
      flag: "wx",
      mode: 0o600,
    });
    stage = "readback";
    if (
      (await unlock(
        JSON.parse(await boundedRead(file, 16 * 1024)),
        values.passphrase,
      )) !== values.key
    )
      throw Error();
    console.log(
      "暗号化した鍵ファイルを作成し、読み戻し一致を確認しました。元の鍵は変更していません。",
    );
  } else {
    if (!backupFile) throw Error();
    stage = "unlock";
    const key = await unlock(
      JSON.parse(await boundedRead(file, 16 * 1024)),
      values.passphrase,
    );
    stage = "decrypt-backup";
    const backup = await openScheduledBackup(
      await boundedRead(backupFile, 12 * 1024 * 1024),
      key,
    );
    stage = "validate-backup";
    assertBackupEnvelope(backup);
    console.log(
      "端末に依存しない鍵ファイルで、指定バックアップの復号と形式確認に成功しました。平文は保存していません。",
    );
  }
} catch {
  console.error(
    "鍵ファイルの処理に失敗しました。入力・パスフレーズ・ファイル・保存先を確認してください。既存ファイルは上書きしません。",
  );
  // 固定の処理名だけを示し、例外本文・入力・パスを出力しない。
  console.error(`処理段階: ${stage}`);
  process.exitCode = 1;
}
