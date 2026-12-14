import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  sealKitSnapshot,
  openKitSnapshot,
  readBounded,
  exportKitSnapshot,
} from "../scripts/kit-encrypted-backup.mjs";
import { encryptBackup } from "../public/backup-crypto.js";
import { mergeLocalPoll } from "../scripts/kit-local-state.mjs";
import {
  restorationPlan,
  restoreSnapshot,
} from "../scripts/kit-local-maintenance.mjs";
const passphrase = "架空の試験用パスフレーズ0123456789";
const row = {
  identity: { termId: "2026", courseId: "A", assignmentId: "P1" },
  title: "日本語の架空課題",
  deadline: "2026-12-09T12:00:00+09:00",
  status: "未提出",
  submitted: false,
};
const text = () =>
  JSON.stringify(
    mergeLocalPoll(
      null,
      { complete: true, failedCourses: 0, count: 1, assignments: [row] },
      "2026-12-08T01:00:00Z",
    ),
  );
test("既存暗号方式でKIT台帳を往復し別用途の暗号文を拒否する", async () => {
  const sealed = await sealKitSnapshot(text(), passphrase);
  assert.equal(JSON.stringify(sealed).includes(row.title), false);
  assert.equal(await openKitSnapshot(sealed, passphrase), text());
  await assert.rejects(
    openKitSnapshot(
      await encryptBackup(
        JSON.stringify({
          purpose: "other",
          version: 1,
          state: JSON.parse(text()),
        }),
        passphrase,
      ),
      passphrase,
    ),
  );
});
test("誤パスフレーズ・改変・不正台帳を拒否する", async () => {
  const sealed = await sealKitSnapshot(text(), passphrase);
  await assert.rejects(openKitSnapshot(sealed, passphrase + "wrong"));
  await assert.rejects(openKitSnapshot({ ...sealed, version: 2 }, passphrase));
  await assert.rejects(
    sealKitSnapshot(
      JSON.stringify({ ...JSON.parse(text()), token: "fixture" }),
      passphrase,
    ),
  );
});
test("実ファイルを書き戻し照合し既存ファイルを上書きしない", async () => {
  const root = await mkdtemp(join(tmpdir(), "kit-encrypted-"));
  try {
    const source = join(root, "state.json"),
      output = join(root, "backup.json");
    await writeFile(source, text());
    assert.deepEqual(await exportKitSnapshot(source, output, passphrase), {
      verified: true,
      count: 1,
    });
    assert.equal(await readFile(source, "utf8"), text());
    const prior = await readFile(output, "utf8");
    await assert.rejects(exportKitSnapshot(source, output, passphrase));
    assert.equal(await readFile(output, "utf8"), prior);
    await assert.rejects(readBounded(output, 4));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("復号後も内容確認値と原本退避を維持して復元する", async () => {
  const root = await mkdtemp(join(tmpdir(), "kit-encrypted-"));
  try {
    const file = join(root, "state.json");
    await writeFile(file, text());
    const backup = await openKitSnapshot(
      await sealKitSnapshot(text(), passphrase),
      passphrase,
    );
    const plan = restorationPlan(text(), backup);
    await assert.rejects(restoreSnapshot(file, backup, "wrong"));
    assert.equal(await restoreSnapshot(file, backup, plan.confirmation), 1);
    assert.equal(
      JSON.parse(await readFile(file, "utf8")).error,
      "restored-needs-refresh",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
