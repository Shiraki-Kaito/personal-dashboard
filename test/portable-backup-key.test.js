import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import path from "node:path";
import { sealScheduledBackup } from "../src/scheduled-backup.js";

test("端末に依存しない鍵控えは暗号化され、実バックアップ形式を復号し秘密を出力しない", async () => {
  const directory = await mkdtemp(
    path.join(tmpdir(), "dashboard-portable-key-"),
  );
  const key = btoa("k".repeat(32)),
    passphrase = "synthetic-passphrase-for-key-only";
  const output = path.join(directory, "key.json"),
    backupFile = path.join(directory, "backup.json");
  const call = (args, input) =>
    spawnSync(process.execPath, ["scripts/portable-backup-key.mjs", ...args], {
      input: JSON.stringify(input),
      encoding: "utf8",
      timeout: 30000,
    });
  try {
    const backup = {
      version: 3,
      ownerId: "fixture",
      scope: {},
      tasks: [],
      automation: { config: null, records: [] },
    };
    await writeFile(backupFile, await sealScheduledBackup(backup, key));
    const created = call(["export", output], { key, passphrase });
    assert.equal(created.status, 0, created.stderr);
    const ciphertext = await readFile(output, "utf8");
    for (const secret of [key, passphrase]) {
      assert.equal(ciphertext.includes(secret), false);
      assert.equal((created.stdout + created.stderr).includes(secret), false);
    }
    assert.notEqual(
      call(["export", output], { key, passphrase }).status,
      0,
      "既存の鍵控えを上書きしない",
    );
    assert.equal(await readFile(output, "utf8"), ciphertext);
    assert.equal(
      call(["verify", output, backupFile], { passphrase }).status,
      0,
      "DPAPI情報なしで復号する",
    );
    const wrong = call(["verify", output, backupFile], {
      passphrase: "different-passphrase-for-key-only",
    });
    assert.notEqual(wrong.status, 0);
    assert.equal((wrong.stdout + wrong.stderr).includes(passphrase), false);
    const changed = JSON.parse(ciphertext);
    changed.encrypted.ciphertext =
      (changed.encrypted.ciphertext[0] === "A" ? "B" : "A") +
      changed.encrypted.ciphertext.slice(1);
    const altered = path.join(directory, "altered.json");
    await writeFile(altered, JSON.stringify(changed));
    assert.notEqual(
      call(["verify", altered, backupFile], { passphrase }).status,
      0,
    );
    assert.notEqual(
      call(["export", path.join(directory, "weak.json")], {
        key,
        passphrase: "short",
      }).status,
      0,
    );
  } finally {
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith("dashboard-portable-key-"));
    await rm(directory, { recursive: true, force: true });
  }
});

test("日本語パスフレーズがパイプのバイト境界で分割されても元の値で復号できる", async () => {
  const directory = await mkdtemp(
    path.join(tmpdir(), "dashboard-portable-key-"),
  );
  try {
    const key = btoa("s".repeat(32));
    const passphrase = "分割入力の日本語パスフレーズ試験-123456";
    const output = path.join(directory, "key.json");
    const backup = path.join(directory, "backup.json");
    await writeFile(
      backup,
      await sealScheduledBackup(
        {
          version: 3,
          ownerId: "fixture",
          scope: {},
          tasks: [],
          automation: { config: null, records: [] },
        },
        key,
      ),
    );
    const child = spawn(
      process.execPath,
      ["scripts/portable-backup-key.mjs", "export", output],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    let diagnostics = "";
    child.stdout.on("data", (chunk) => (diagnostics += chunk.toString()));
    child.stderr.on("data", (chunk) => (diagnostics += chunk.toString()));
    const exited = once(child, "close");
    const input = Buffer.from("\uFEFF" + JSON.stringify({ key, passphrase }));
    const boundary = input.indexOf(Buffer.from("分")) + 1;
    child.stdin.write(input.subarray(0, boundary));
    await new Promise((resolve) => setTimeout(resolve, 200));
    child.stdin.end(input.subarray(boundary));
    assert.equal((await exited)[0], 0, diagnostics);
    const verified = spawnSync(
      process.execPath,
      ["scripts/portable-backup-key.mjs", "verify", output, backup],
      {
        input: JSON.stringify({ passphrase }),
        encoding: "utf8",
        timeout: 30000,
      },
    );
    assert.equal(verified.status, 0, verified.stderr);
    for (const secret of [key, passphrase])
      assert.equal(diagnostics.includes(secret), false);
  } finally {
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith("dashboard-portable-key-"));
    await rm(directory, { recursive: true, force: true });
  }
});
