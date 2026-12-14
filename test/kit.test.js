import { manualKit } from "../src/kit-manual.js";
import { kitRegistrationPreview } from "../src/kit-preview.js";
import {
  uploadWithStatus,
  sendLocalOutbox,
  automaticUpload,
  kitImportSource,
} from "../scripts/kit-local-upload.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { importKit, kitSignature, kitView } from "../src/kit-ingest.js";
import { validateKitEnvelope, kitInstant } from "../src/kit-schema.js";
import { kitTaskCandidates } from "../src/kit-sources.js";
import {
  candidateVersion,
  reviewCandidate,
  saveCandidateReview,
} from "../src/automation-review.js";
import { registrationBody, candidateDigest } from "../src/task-registration.js";
import {
  createAutomationBackup,
  automationRestoreEntries,
} from "../src/automation-backup.js";
import { envelopeFromMcp, deliverKit } from "../scripts/kit-collector.mjs";
const now = Date.parse("2026-12-07T12:00:00+09:00");
test("自動送信の再試行上限・次回復旧・同じ取得の送信抑止", async () => {
  const root = await mkdtemp(join(tmpdir(), "kit-auto-"));
  try {
    const p = { ...payload(), source: kitImportSource, version: 2,
      outcome: "partial", errorCode: "identity",
      verification: { readComplete: true, unresolvedIdentityCount: 6 } };
    const sent = [], delays = [], prepare = async () => p;
    await assert.rejects(automaticUpload(root, "secret", { prepare,
      wait: async (ms) => delays.push(ms), send: async (_, __, pending) => {
        sent.push(JSON.stringify(pending)); throw Error("network");
      } }));
    assert.equal(sent.length, 3); assert.equal(new Set(sent).size, 1);
    assert.deepEqual(delays, [2000, 10000]);
    const file = join(root, "import-outbox.json");
    assert.deepEqual(JSON.parse(await readFile(file)).pending, p);
    const result = await automaticUpload(root, "secret", { prepare,
      send: async (_, __, pending) => {
        assert.deepEqual(pending, p);
        return { accepted: true, duplicate: true, receipt: { runId: p.runId } };
      } });
    assert.equal(result.delivered, 1); assert.equal(result.duplicate, true);
    assert.equal(JSON.parse(await readFile(file)).pending, null);
    const again = await automaticUpload(root, "secret", { prepare,
      send: async () => { throw Error("must not resend"); } });
    assert.equal(again.attempts, 0);
    await assert.rejects(automaticUpload(root, "secret", {
      prepare: async () => { throw Error("collection failed"); } }));
    assert.equal(JSON.parse(await readFile(file)).sequence, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test("課題名の締切指定を提出受付終了と同じと決めつけず確認待ちにする", async () => {
  const s = store(),
    p = payload();
  p.assignments[0].title = "架空レポート【12月1日締め切り】";
  await importKit(await request(p), env, s, now);
  const candidate = (await kitTaskCandidates(env, s, true, now))[0];
  assert.equal(candidate.ready, false);
  assert.match(candidate.reason, /本人確認/);
  assert.match(candidate.evidence, /提出受付終了/);
});
test("MCP応答の欠落・構造変更は秘密値を含まない取得失敗として報告する", () => {
  for (const data of [
    null,
    { count: 1, assignments: [null] },
    { count: 1, assignments: [{ title: "架空課題" }] },
  ]) {
    const result = envelopeFromMcp(
      { content: [{ type: "text", text: JSON.stringify(data) }] },
      {
        source: "fixture-source",
        sequence: 1,
        from: "2026-12-01",
        to: "2026-12-31",
        now,
      },
    );
    assert.equal(result.outcome, "failed");
    assert.equal(result.errorCode, "parse");
    assert.deepEqual(result.assignments, []);
  }
});
test("取得ジョブの再起動は未送信記録を維持しfixture設定を外しても送信を拒否", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kit-collector-test-"));
  try {
    const fixture = join(dir, "fixture.json");
    const configPath = join(dir, "config.json");
    const statePath = join(dir, "state.json");
    await writeFile(
      fixture,
      JSON.stringify({
        content: [
          { type: "text", text: JSON.stringify({ count: 0, assignments: [] }) },
        ],
      }),
    );
    const config = {
      fixture,
      statePath,
      source: "fixture-source",
      from: "2026-12-01",
      to: "2026-12-31",
    };
    await writeFile(configPath, JSON.stringify(config));
    const run = (...args) =>
      spawnSync(
        process.execPath,
        ["scripts/kit-collector.mjs", configPath, ...args],
        { encoding: "utf8", timeout: 10000 },
      );
    assert.equal(run().status, 0);
    const before = await readFile(statePath, "utf8");
    assert.equal(run().status, 0);
    assert.equal(await readFile(statePath, "utf8"), before);
    delete config.fixture;
    await writeFile(configPath, JSON.stringify(config));
    assert.equal(run("--send").status, 1);
    assert.equal(await readFile(statePath, "utf8"), before);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
const env = {
  KIT_IMPORT_KEY: "ab".repeat(32),
  KIT_IMPORT_SOURCE: "fixture-source",
  KIT_IDENTITY_PROFILE: "native-v1",
};
function store() {
  const data = new Map();
  return {
    get: async (k) => structuredClone(data.get(k)),
    put: async (k, v) => data.set(k, structuredClone(v)),
    delete: async (k) => data.delete(k),
    list: async ({ prefix }) =>
      new Map([...data].filter(([k]) => k.startsWith(prefix))),
  };
}
function payload(sequence = 1) {
  return {
    version: 1,
    source: env.KIT_IMPORT_SOURCE,
    runId: "run-" + sequence,
    sequence,
    collectedAt: "2026-12-07T12:00:00+09:00",
    range: { from: "2026-12-01", to: "2026-12-31" },
    outcome: "complete",
    errorCode: "none",
    assignments: [
      {
        identity: {
          termId: "2026-winter",
          courseId: "course-a",
          assignmentId: "task-a",
        },
        course: "架空講義",
        title: "架空課題",
        type: "レポート課題",
        startsAt: null,
        deadline: "2026-12-08T00:01:00+09:00",
        state: "unsubmitted",
        statusText: "未提出",
      },
    ],
  };
}
let nonceCount = 0;
async function request(body = payload(), overrides = {}) {
  const timestamp = String(now),
    nonce = (++nonceCount).toString(16).padStart(32, "0");
  const signature = await kitSignature(
    env.KIT_IMPORT_KEY,
    timestamp,
    nonce,
    body,
  );
  return new Request("https://dashboard.test/api/kit/import", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Kit-Time": timestamp,
      "X-Kit-Nonce": nonce,
      "X-Kit-Signature": signature,
      ...overrides,
    },
    body: JSON.stringify(body),
  });
}
test("KITは署名なし・改変・期限外・別取得元・Origin付き要求を拒否し、本人APIを代用しない", async () => {
  const s = store();
  assert.equal((await importKit(await request(), {}, s, now)).status, 503);
  for (const headers of [
    { "X-Kit-Signature": "00".repeat(32) },
    { "X-Kit-Time": String(now - 300001) },
    { Origin: "https://dashboard.test" },
  ])
    assert.ok(
      (await importKit(await request(payload(), headers), env, s, now))
        .status >= 400,
    );
  const other = payload();
  other.source = "different";
  assert.equal(
    (await importKit(await request(other), env, s, now)).status,
    403,
  );
  assert.equal(await s.get("kit:state"), undefined);
});
test("KIT再送は冪等、署名リプレイ・古い取得・同じ連番の異なる内容は拒否", async () => {
  const s = store(),
    req = await request();
  assert.equal((await importKit(req.clone(), env, s, now)).status, 200);
  assert.equal((await importKit(req, env, s, now)).status, 409);
  assert.equal(
    (await (await importKit(await request(), env, s, now)).json()).duplicate,
    true,
  );
  const conflict = payload();
  conflict.assignments[0].title = "別の内容";
  assert.equal(
    (await importKit(await request(conflict), env, s, now)).status,
    409,
  );
  await importKit(await request(payload(2)), env, s, now);
  assert.equal((await importKit(await request(), env, s, now)).status, 409);
});
test("異常日付・不明状態・重複ID・過大入力・秘密値の余計なフィールドを拒否", () => {
  assert.equal(kitInstant("2026-02-30T12:00:00+09:00"), false);
  assert.equal(kitInstant("2026-12-07T24:30:00+09:00"), false);
  for (const edit of [
    (p) => (p.password = "bad"),
    (p) => (p.assignments[0].state = "done"),
    (p) => p.assignments.push({ ...p.assignments[0] }),
    (p) => (p.range.to = "2027-02-30"),
    (p) => (p.assignments[0].deadline = "2026-12-08"),
    (p) => (p.assignments = Array(201).fill(p.assignments[0])),
  ]) {
    const p = payload();
    edit(p);
    assert.throws(() => validateKitEnvelope(p));
  }
});
test("締切変更でも恒久IDは変わらず、時刻・状態の変更を検知し同名別課題を区別", async () => {
  const s = store();
  await importKit(await request(), env, s, now);
  const before = (await kitTaskCandidates(env, s, true, now))[0];
  assert.equal(before.ready, true);
  assert.equal(before.due, "2026-12-08");
  assert.equal(before.deadlineAt, "2026-12-08T00:01:00+09:00");
  const next = payload(2);
  next.assignments[0].deadline = "2026-12-08T23:59:00+09:00";
  next.assignments.push({
    ...next.assignments[0],
    identity: { ...next.assignments[0].identity, assignmentId: "task-b" },
  });
  await importKit(await request(next), env, s, now);
  const after = await kitTaskCandidates(env, s, true, now);
  assert.equal(after[0].id, before.id);
  assert.notEqual(after[0].sourceVersion, before.sourceVersion);
  assert.notEqual(after[0].id, after[1].id);
  assert.match(registrationBody(after[0], "fixture"), /23:59:00\+09:00/);
});
test("VPN・ログイン失敗と部分取得は成功キャッシュを保持し、本人確認でも登録停止を迂回できない", async () => {
  const s = store();
  await importKit(await request(), env, s, now);
  const original = (await kitTaskCandidates(env, s, true, now))[0];
  for (const [index, errorCode] of [
    "vpn",
    "login",
    "timeout",
    "parse",
  ].entries()) {
    const p = {
      ...payload(index + 2),
      outcome: "failed",
      errorCode,
      assignments: [],
    };
    await importKit(await request(p), env, s, now);
  }
  const blocked = (await kitTaskCandidates(env, s, true, now))[0];
  assert.equal(blocked.ready, false);
  assert.equal(blocked.registrationBlocked, true);
  const review = {
    version: await candidateVersion(original),
    configRevision: "r",
    revision: "review",
    decision: "accept",
    title: original.title,
    due: original.due,
    status: "todo",
  };
  assert.equal(
    (await reviewCandidate(blocked, review, { revision: "r" })).ready,
    false,
  );
  await s.put("automation:config", { revision: "r", project: "p" });
  await s.put("automation:run", { configRevision: "r", candidates: [blocked] });
  await assert.rejects(
    () =>
      saveCandidateReview(
        s,
        {
          id: blocked.id,
          configRevision: "r",
          decision: "accept",
          version: "unused",
        },
        [],
      ),
    /登録確認は保存できません/,
  );
  const partial = {
    ...payload(6),
    outcome: "partial",
    errorCode: "pagination",
    assignments: [],
  };
  await importKit(await request(partial), env, s, now);
  assert.equal((await kitView(env, s, now)).assignments.length, 1);
  assert.equal((await kitView(env, s, now)).last.outcome, "partial");
});
test("安定IDなし・識別未検証・復元後・古い情報は自動登録しない。空一覧や提出済みも削除を指示しない", async () => {
  const s = store(),
    p = payload();
  p.assignments[0].identity = null;
  await importKit(await request(p), env, s, now);
  assert.equal((await kitTaskCandidates(env, s, true, now)).length, 0);
  assert.equal((await kitView(env, s, now)).unknownIdentity, 1);
  await importKit(await request(payload(2)), env, s, now);
  assert.equal(
    (
      await kitTaskCandidates(
        { ...env, KIT_IDENTITY_PROFILE: "" },
        s,
        true,
        now,
      )
    )[0].ready,
    false,
  );
  assert.equal(
    (await kitTaskCandidates(env, s, true, now + 7 * 3600000))[0].ready,
    false,
  );
  const submitted = payload(3);
  submitted.assignments[0].state = "submitted";
  submitted.assignments[0].statusText = "提出済";
  await importKit(await request(submitted), env, s, now);
  assert.equal(
    (await kitTaskCandidates(env, s, true, now))[0].registrationBlocked,
    true,
  );
  await importKit(
    await request({ ...payload(4), assignments: [] }),
    env,
    s,
    now,
  );
  assert.equal((await kitTaskCandidates(env, s, true, now)).length, 0);
});
test("KITバックアップに鍵・nonceを入れず、復元はKIT無効・再取得待ちにする", async () => {
  const s = store();
  await importKit(await request(), env, s, now);
  await s.put("automation:config", {
    project: "p",
    accountIds: [],
    sourceIds: [],
    reporter: "",
    driveScope: null,
    kitEnabled: true,
  });
  const scope = { projects: [{ project: "p" }], drive: null };
  const backup = await createAutomationBackup(s, scope);
  const entries = automationRestoreEntries(backup, scope);
  assert.equal(entries.get("automation:config").kitEnabled, false);
  assert.equal(entries.get("kit:state").restored, true);
  assert.equal(JSON.stringify(backup).includes(env.KIT_IMPORT_KEY), false);
  const restored = store();
  for (const [key, value] of entries) await restored.put(key, value);
  assert.equal(
    (await kitTaskCandidates(env, restored, true, now))[0].ready,
    false,
  );
});
test("現行MCPのID欠落・全件保証なしはpartialになり、rawの秘密値をコピーしない", () => {
  const row = {
    course: "架空講義",
    title: "課題",
    type: "提出",
    startsAt: null,
    deadline: "2026-12-08T23:59:00+09:00",
    status: "未提出",
    submitted: false,
    password: "not copied",
  };
  const result = envelopeFromMcp(
    {
      content: [
        {
          type: "text",
          text: JSON.stringify({ count: 1, assignments: [row] }),
        },
      ],
    },
    {
      source: env.KIT_IMPORT_SOURCE,
      sequence: 1,
      from: "2026-12-01",
      to: "2026-12-31",
      now,
    },
  );
  assert.equal(result.outcome, "partial");
  assert.equal(result.assignments[0].identity, null);
  assert.equal(JSON.stringify(result).includes("password"), false);
});
test("取得ジョブは別パス・平文HTTP・リダイレクトを許可せず署名付きで同じpayloadを再送する", async () => {
  await assert.rejects(() =>
    deliverKit(
      "http://example.test/api/kit/import",
      env.KIT_IMPORT_KEY,
      payload(),
      () => assert.fail(),
    ),
  );
  await assert.rejects(() =>
    deliverKit(
      "https://example.test/api/automation",
      env.KIT_IMPORT_KEY,
      payload(),
      () => assert.fail(),
    ),
  );
  await deliverKit(
    "https://example.test/api/kit/import",
    env.KIT_IMPORT_KEY,
    payload(),
    async (url, options) => {
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Authorization, undefined);
      assert.equal(
        await kitSignature(
          env.KIT_IMPORT_KEY,
          options.headers["X-Kit-Time"],
          options.headers["X-Kit-Nonce"],
          JSON.parse(options.body),
          options.headers["X-Kit-Signature"],
        ),
        true,
      );
      return Response.json({ accepted: true });
    },
  );
});

test("v2はID未確定だけを保留して確認済み課題を利用し、次の通信失敗で停止する", async () => {
  const s = store(),
    p = payload();
  p.version = 2;
  p.outcome = "partial";
  p.errorCode = "identity";
  p.verification = { readComplete: true, unresolvedIdentityCount: 6 };
  assert.equal((await importKit(await request(p), env, s, now)).status, 200);
  const view = await kitView(env, s, now);
  assert.equal(view.unresolvedIdentityCount, 6);
  assert.equal(view.verifiedSubset, true);
  assert.equal((await kitTaskCandidates(env, s, true, now))[0].ready, true);
  const again = await importKit(await request(p), env, s, now);
  assert.equal((await again.json()).duplicate, true);
  const failed = payload(2);
  failed.outcome = "failed";
  failed.errorCode = "timeout";
  failed.assignments = [];
  await importKit(await request(failed), env, s, now);
  assert.equal((await kitTaskCandidates(env, s, true, now))[0].ready, false);
  assert.equal((await kitView(env, s, now)).assignments.length, 1);
  const next = { ...p, runId: "run-3", sequence: 3 };
  await importKit(await request(next), env, s, now);
  assert.equal((await kitTaskCandidates(env, s, true, now))[0].ready, true);
});
test("v2はページ欠落や不正な証跡を確認済み部分として受け付けない", () => {
  const base = {
    ...payload(),
    version: 2,
    outcome: "partial",
    errorCode: "identity",
    verification: { readComplete: true, unresolvedIdentityCount: 6 },
  };
  for (const edit of [
    (p) => (p.verification.readComplete = false),
    (p) => (p.verification.unresolvedIdentityCount = 0),
    (p) => (p.verification.unresolvedIdentityCount = -1),
    (p) => (p.errorCode = "pagination"),
    (p) => (p.assignments[0].identity = null),
    (p) => (p.version = 1),
    (p) => (p.verification.secret = "x"),
  ]) {
    const p = structuredClone(base);
    edit(p);
    assert.throws(() => validateKitEnvelope(p));
  }
});

test("v2確認済み部分のバックアップ復元は登録停止と再取得待ちを維持する", async () => {
  const s = store(),
    p = {
      ...payload(),
      version: 2,
      outcome: "partial",
      errorCode: "identity",
      verification: { readComplete: true, unresolvedIdentityCount: 6 },
    };
  await importKit(await request(p), env, s, now);
  const scope = { projects: [{ project: "p" }], drive: null };
  const backup = await createAutomationBackup(s, scope);
  const entries = automationRestoreEntries(backup, scope),
    restored = store();
  for (const [k, v] of entries) await restored.put(k, v);
  assert.equal(
    entries.get("kit:state").cache.verification.unresolvedIdentityCount,
    6,
  );
  assert.equal(
    (await kitTaskCandidates(env, restored, true, now))[0].ready,
    false,
  );
});
import { registerCandidate } from "../src/task-registration.js";
import { ownerId } from "../src/github.js";

test("KIT v2候補も作成応答消失・台帳復旧で二重登録しない", async () => {
  const s = store(),
    p = {
      ...payload(),
      version: 2,
      outcome: "partial",
      errorCode: "identity",
      verification: { readComplete: true, unresolvedIdentityCount: 6 },
    };
  await importKit(await request(p), env, s, now);
  const candidate = (await kitTaskCandidates(env, s, true, now))[0];
  let writes = 0;
  const items = [];
  const github = async (query, variables) => {
    if (query.startsWith("mutation")) {
      writes++;
      items.push({
        id: "created",
        isArchived: false,
        content: { title: variables.input.title, body: variables.input.body },
      });
      throw Error("response lost");
    }
    return {
      viewer: { id: ownerId },
      node: {
        id: variables.project,
        owner: { id: ownerId },
        public: false,
        items: {
          totalCount: items.length,
          nodes: items,
          pageInfo: { hasNextPage: false },
        },
      },
    };
  };
  assert.equal(
    (await registerCandidate(s, "p", candidate, github, now)).phase,
    "confirmed",
  );
  assert.equal(
    (await registerCandidate(s, "p", candidate, github, now)).phase,
    "confirmed",
  );
  assert.equal(
    (await registerCandidate(store(), "p", candidate, github, now)).phase,
    "confirmed",
  );
  assert.equal(writes, 1);
  const changed = { ...candidate, title: "変更された課題名" };
  assert.equal(
    (await registerCandidate(store(), "p", changed, github, now)).phase,
    "conflict",
  );
  assert.equal(writes, 1);
});

test("v2取込の保存済み内容の受領証を照合し、不一致では成功にしない", async () => {
  const s = store(),
    p = {
      ...payload(),
      version: 2,
      outcome: "partial",
      errorCode: "identity",
      verification: { readComplete: true, unresolvedIdentityCount: 6 },
    };
  const response = await importKit(await request(p), env, s, now),
    body = await response.json();
  assert.equal(
    body.receipt.payloadDigest,
    await candidateDigest(JSON.stringify(p)),
  );
  assert.equal(body.receipt.assignmentCount, 1);
  assert.equal(body.receipt.unresolvedIdentityCount, 6);
  for (const patch of [
    { assignmentCount: 2 },
    { payloadDigest: "0".repeat(64) },
    { sequence: 99 },
    { unresolvedIdentityCount: 0 },
  ])
    await assert.rejects(
      deliverKit(
        "https://dashboard.test/api/kit/import",
        env.KIT_IMPORT_KEY,
        p,
        async () =>
          Response.json({ ...body, receipt: { ...body.receipt, ...patch } }),
      ),
    );
  const broken = store(),
    put = broken.put;
  broken.put = async (k, v) => {
    if (k !== "kit:state") await put(k, v);
  };
  assert.equal(
    (await importKit(await request(p), env, broken, now)).status,
    503,
  );
});
test("ローカル送信は応答消失時に同じ取得番号を保持し、照合後だけ受領済みにする", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kit-outbox-"));
  try {
    const file = join(dir, "outbox.json"),
      p = {
        ...payload(),
        source: kitImportSource,
        version: 2,
        verification: { readComplete: true, unresolvedIdentityCount: 0 },
      };
    await writeFile(file, JSON.stringify({ sequence: 0, pending: p }));
    const before = await readFile(file, "utf8");
    await assert.rejects(
      sendLocalOutbox(file, env.KIT_IMPORT_KEY, async () => {
        throw Error("lost");
      }),
    );
    assert.equal(await readFile(file, "utf8"), before);
    await sendLocalOutbox(
      file,
      env.KIT_IMPORT_KEY,
      async (url, key, pending) => {
        assert.equal(
          url,
          "https://personal-dashboard.kait0.workers.dev/api/kit/import",
        );
        assert.deepEqual(pending, p);
        return { accepted: true, duplicate: true, receipt: { runId: p.runId } };
      },
    );
    const saved = JSON.parse(await readFile(file, "utf8"));
    assert.equal(saved.pending, null);
    assert.equal(saved.sequence, 1);
    assert.equal(JSON.stringify(saved).includes(env.KIT_IMPORT_KEY), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("確認専用一覧は提出済み・期限到達・ID保留を除き、期限順と要確認を分離する", () => {
  const p = payload();
  const row = { ...p.assignments[0], state: "unsubmitted", title: "課題", deadline: new Date(now + 60000).toISOString() };
  p.assignments = [
    { ...row, title: "後", deadline: new Date(now + 120000).toISOString() },
    row, { ...row, state: "submitted" }, { ...row, deadline: new Date(now).toISOString() },
    { ...row, identity: null }, { ...row, state: "unknown" },
    { ...row, title: "締切指定あり" }, { ...row, deadline: null },
  ];
  const state = { cache: p, last: { runId: p.runId, unresolvedIdentityCount: 6 } };
  const before = JSON.stringify(state);
  const result = kitRegistrationPreview(state, now);
  assert.deepEqual(result.candidates.map(x => x.title), ["課題", "後"]);
  assert.equal(result.review.length, 2);
  assert.deepEqual(result.excluded, { submitted: 1, expired: 1, identity: 1, unknown: 1 });
  assert.equal(result.held, 6); assert.equal(result.registrationEnabled, false);
  assert.equal(JSON.stringify(state), before);
  assert.equal(kitRegistrationPreview({ ...state, restored: true }, now).candidates.length, 0);
  assert.equal(kitRegistrationPreview({ ...state, last: { runId: "failed" } }, now).candidates.length, 0);
  assert.equal(kitRegistrationPreview(state, now + 7 * 3600000).candidates.length, 0);
  assert.equal(kitRegistrationPreview(null, now).candidates.length, 0);
});

test("単件登録は本人確認の有効な計画だけを使い、変更・期限切れを拒否して同じ課題を増やさない", async () => {
  const s = store(), p = payload();
  await importKit(await request(p), env, s, now);
  const config = { project: "project", enabled: true, kitEnabled: false };
  await s.put("automation:config", config);
  const manualEnv = { ...env, KIT_IDENTITY_PROFILE: "disabled", PROJECT_CONFIG: JSON.stringify({project:"project",title:"タスク"}) };
  const rows = []; let mutations = 0;
  const api = async (q, v, read) => {
    if (!read) { mutations++; rows.push({id:"item",isArchived:false,content:{title:v.input.title,body:v.input.body}}); return {}; }
    return {viewer:{id:ownerId},node:{id:"project",public:false,owner:{id:ownerId},items:{totalCount:rows.length,nodes:rows,pageInfo:{hasNextPage:false}}}};
  };
  const select = {action:"kit-preview", key:JSON.stringify(p.assignments[0].identity)};
  const plan = await manualKit(manualEnv,s,select,api,now);
  assert.equal(mutations,0); assert.equal(plan.title,"架空講義：架空課題");
  await assert.rejects(manualKit(manualEnv,s,{action:"kit-register",token:"wrong"},api,now));
  await assert.rejects(manualKit(manualEnv,s,{action:"kit-register",token:plan.token},api,now+600001));
  const changed = await s.get("kit:state"); changed.cache.assignments[0].title="変更";
  await s.put("kit:state",changed);
  await assert.rejects(manualKit(manualEnv,s,{action:"kit-register",token:plan.token},api,now));
  changed.cache.assignments[0].title=p.assignments[0].title; await s.put("kit:state",changed);
  const input={action:"kit-register",token:plan.token};
  assert.equal((await manualKit(manualEnv,s,input,api,now)).phase,"confirmed");
  assert.equal((await manualKit(manualEnv,s,input,api,now)).phase,"confirmed");
  assert.equal(mutations,1); assert.equal(rows.length,1);
  assert.deepEqual(await s.get("automation:config"),config);
  rows[0].content.title = "GitHubで変更";
  assert.equal((await manualKit(manualEnv,s,input,api,now)).phase,"conflict");
  assert.equal(mutations,1);
  changed.cache.assignments[0].state="submitted";await s.put("kit:state",changed);
  await assert.rejects(manualKit(manualEnv,s,select,api,now));
  assert.equal(mutations,1);
  const records = await s.list({prefix:"automation:registration:project:"});
  const record = [...records.values()][0];
  const view = await kitView(manualEnv,s,now);
  assert.equal(view.preview.candidates.length,0);
  assert.equal(view.preview.recovery.length,1);
  const readonly = async (q,v,read) => { assert.equal(read,true); return api(q,v,read); };
  const reconcile = {action:"kit-reconcile",id:record.candidateId};
  assert.equal((await manualKit(manualEnv,s,reconcile,readonly,now+7*3600000)).phase,"conflict");
  rows[0].content.title=record.title;
  assert.equal((await manualKit(manualEnv,s,reconcile,readonly,now+7*3600000)).phase,"confirmed");
  const restoredView = await kitView(manualEnv,s,now);
  assert.equal(restoredView.preview.registered.length,1);
  assert.equal(restoredView.preview.candidates.length,0);
  changed.cache.assignments=[];
  await s.put("kit:state",changed);
  const outside = await kitView(manualEnv,s,now);
  assert.equal(outside.preview.registered.length,1);
  assert.equal(outside.preview.registered[0].outsideScope,true);
  assert.equal((await manualKit(manualEnv,s,reconcile,readonly,now)).phase,"confirmed");
  assert.equal(mutations,1);
  rows.length=0;
  assert.equal((await manualKit(manualEnv,s,reconcile,readonly,now)).phase,"unknown");
  await assert.rejects(manualKit(manualEnv,s,{action:"kit-reconcile",id:"0".repeat(64)},readonly,now));
  assert.equal(mutations,1);
});

test('KIT登録はレポート課題とポートフォリオに限定し自己点検・未知種別を除外する', async () => {
  for (const type of ['レポート課題', 'ポートフォリオ', '自己点検', '未知']) {
    const p=payload();p.assignments[0].type=type;
    const state={cache:p,last:{runId:p.runId},source:env.KIT_IMPORT_SOURCE};
    const allowed=['レポート課題','ポートフォリオ'].includes(type);
    assert.equal(kitRegistrationPreview(state,now).candidates.length,allowed?1:0);
    const rows=await kitTaskCandidates(env,{get:async()=>state},true,now);
    assert.equal(rows.length,allowed?1:0);
  }
});

test("KIT通信障害は署名・時刻・項目を検証し、課題や連番を変更しない",async()=>{
  const s=store();
  await importKit(await request(),env,s,now);
  const before=await s.get("kit:state");
  const failure={kind:"kit-failure",source:env.KIT_IMPORT_SOURCE,at:now+1000,stage:"timeout"};
  for(const invalid of [{extra:true},{stage:"other"},{at:now-300001},{source:"other"}]){
    assert.equal((await importKit(await request({...failure,...invalid}),env,s,now)).status,400);
  }
  assert.equal((await importKit(await request(failure,{"X-Kit-Signature":"00".repeat(32)}),env,s,now)).status,401);
  assert.equal((await importKit(await request(failure),env,s,now)).status,200);
  assert.equal((await importKit(await request(failure),env,s,now)).status,409);
  assert.deepEqual(await s.get("kit:state"),before);
  assert.equal((await kitView(env,s,now+2000)).failure.stage,"timeout");
  const next={...payload(2),collectedAt:"2026-12-07T12:00:02+09:00"};
  assert.equal((await importKit(await request(next),env,s,now+2000)).status,200);
  assert.equal((await kitView(env,s,now+2000)).failure,null);
});

test("失敗時は課題や認証情報を含まない状態だけを送り、失敗結果は維持する",async()=>{
  const root=await mkdtemp(join(tmpdir(),"kit-health-"));
  try {
    await writeFile(join(root,"direct-job-result.json"),JSON.stringify({
      at:new Date(now).toISOString(),ok:false,stage:"login",private:"excluded"
    }));
    const sent=[];
    await assert.rejects(uploadWithStatus(root,"fixture",async (url,key,p)=>sent.push(p)));
    assert.deepEqual(sent,[{source:kitImportSource,at:now,stage:"login",kind:"kit-failure"}]);
    assert.equal(JSON.parse(await readFile(join(root,"import-job-result.json"))).ok,false);
  }finally{await rm(root,{recursive:true,force:true});}
});
