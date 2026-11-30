// 明示指定した本人の非公開「ダッシュボード試作」でのみ、架空データ1件を作成・照合・除去する。
import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import {
  registerCandidate,
  registrationInventory,
} from "../src/task-registration.js";
import { ownerId } from "../src/github.js";
const project = process.argv[2];
if (!/^PVT_[A-Za-z0-9_-]+$/.test(project || ""))
  throw Error("試験用Project IDを指定してください");
async function request(query, variables) {
  const child = spawnSync("gh", ["api", "graphql", "--input", "-"], {
    input: JSON.stringify({ query, variables }),
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (child.status !== 0)
    throw Error("GitHub CLI request failed; no secret or response body logged");
  const result = JSON.parse(child.stdout);
  if (result.errors || !result.data) throw Error("GraphQL failed");
  return result.data;
}
const check = await request(
  "query($project:ID!){viewer{id} node(id:$project){... on ProjectV2{id title public owner{... on User{id}}}}}",
  { project },
);
if (
  check.viewer.id !== ownerId ||
  check.node?.owner?.id !== ownerId ||
  check.node.public !== false ||
  check.node.title !== "ダッシュボード試作"
)
  throw Error("試験対象以外では実行しません");
await mkdir(".security-tools", { recursive: true });
const filename = ".security-tools/live-task-registration-state.json";
let state = {};
try {
  state = JSON.parse(await readFile(filename, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
if (state.completed) {
  console.log("This verification has already completed.");
  process.exit(0);
}
const storage = {
  get: async (key) => state[key],
  put: async (key, value) => {
    state[key] = value;
    await writeFile(filename, JSON.stringify(state));
  },
};
const candidate = {
  id: "verification-20261130",
  title: "[検証用] 自動タスク登録の照合 20261130",
  due: "2026-12-01",
  sourceUrl: "https://example.com/",
  evidence: "架空データ。実メールやDrive本文は含みません。",
};
const before = await registrationInventory(project, request);
if (state.cleanup) {
  if (before.some((item) => item.id === state.cleanup.itemId))
    throw Error("削除後の反映待ちです。追加削除は行いません");
  state.completed = true;
  state.verifiedAt = new Date().toISOString();
  await writeFile(filename, JSON.stringify(state));
  console.log(
    JSON.stringify({
      created: true,
      readBackVerified: true,
      secondRunSameItem: true,
      testItemRemoved: true,
    }),
  );
  process.exit(0);
}
const result = await registerCandidate(storage, project, candidate, request);
if (result.phase !== "confirmed")
  throw Error("作成結果が未確認です。記録を保持して停止します");
const again = await registerCandidate(storage, project, candidate, request);
if (again.itemId !== result.itemId) throw Error("重複検査失敗");
const current = await registrationInventory(project, request);
const item = current.find((item) => item.id === result.itemId);
if (
  !item ||
  item.content.title !== result.title ||
  item.content.body !== result.body ||
  item.isArchived
)
  throw Error("試験項目が変更されたため削除しません");
state.cleanup = { itemId: result.itemId };
await writeFile(filename, JSON.stringify(state));
await request(
  "mutation($input:DeleteProjectV2ItemInput!){deleteProjectV2Item(input:$input){deletedItemId}}",
  { input: { projectId: project, itemId: result.itemId } },
);
const after = await registrationInventory(project, request);
if (after.some((item) => item.id === result.itemId))
  throw Error("試験項目の削除を確認できません");
const previousIds = before
  .filter((item) => item.id !== result.itemId)
  .map((item) => item.id)
  .sort();
if (
  JSON.stringify(previousIds) !==
  JSON.stringify(after.map((item) => item.id).sort())
)
  throw Error("既存の一覧が変わりました。復元で上書きせず調査してください");
state.completed = true;
state.verifiedAt = new Date().toISOString();
await writeFile(filename, JSON.stringify(state));
console.log(
  JSON.stringify({
    created: true,
    readBackVerified: true,
    secondRunSameItem: true,
    testItemRemoved: true,
    existingIdsUnchanged: true,
  }),
);
