import test from "node:test";
import assert from "node:assert/strict";
import {
  validReporterAliases,
  reporterNames,
} from "../src/automation-names.js";
import { documentFacts } from "../src/progress-evidence.js";
import { automationRestoreEntries } from "../src/automation-backup.js";

test("本人が指定した別表記だけに一致し、部分一致や他人を本人扱いしない", () => {
  const paragraph = (text, level) => ({
    paragraph: {
      elements: [{ textRun: { content: text } }],
      ...(level === undefined ? {} : { bullet: { nestingLevel: level } }),
    },
  });
  const document = {
    body: {
      content: [
        paragraph("2026-12-03 定例"),
        ...["山田", "担当-山田", "山田さん", "山田別人"].flatMap((name) => [
          paragraph(name, 0),
          paragraph("Next Actions", 1),
          paragraph("原稿を作成", 2),
        ]),
      ],
    },
  };
  const config = {
    reporter: "山田太郎",
    reporterAliases: ["山田", "担当-山田"],
  };
  const parsed = documentFacts(
    document,
    { id: "fixture" },
    reporterNames(config),
  );
  assert.deepEqual(
    parsed.facts.map((f) => f.personal),
    [true, true, false, false],
  );
  for (const bad of [
    "名前",
    [""],
    ["a\nb"],
    ["Ａ", "A"],
    Array(6).fill("名前"),
    ["x".repeat(41)],
  ])
    assert.equal(validReporterAliases(bad), false);
});

test("別表記の復元でも自動登録を停止し、不正な別表記は拒否する", () => {
  const backup = {
    config: {
      project: "p",
      accountIds: [],
      sourceIds: [],
      driveMode: "all",
      reporter: "山田太郎",
      reporterAliases: ["山田"],
      driveScope: "scope",
    },
    records: [],
  };
  const scope = { projects: [{ project: "p" }], drive: "scope" };
  const value = automationRestoreEntries(backup, scope).get(
    "automation:config",
  );
  assert.deepEqual(value.reporterAliases, ["山田"]);
  assert.equal(value.enabled, false);
  backup.config.reporterAliases = ["\n"];
  assert.throws(() => automationRestoreEntries(backup, scope));
});
