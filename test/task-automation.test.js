import { storeAutomationGrant } from "../src/automation-connection.js";
import test from "node:test";
import assert from "node:assert/strict";
import { ownerId } from "../src/github.js";
import {
  registerCandidate,
  registrationInventory,
} from "../src/task-registration.js";
import {
  mailTaskCandidates,
  driveTaskCandidates,
} from "../src/task-sources.js";
import {
  runTaskAutomation,
  stopAutomation,
  continueAutomationScan,
  automationView,
} from "../src/task-automation.js";
const storage = () => {
  const data = new Map();
  return {
    get: async (key) => structuredClone(data.get(key)),
    put: async (key, value) => data.set(key, structuredClone(value)),
    list: async ({ prefix }) =>
      new Map([...data].filter(([key]) => key.startsWith(prefix))),
  };
};
const candidate = {
  id: "source-hash",
  title: "試験タスク",
  evidence: "提出依頼",
  due: "2026-12-01",
  sourceUrl: "https://example.test/source",
};
test("未対応資料の一覧は本文や除外ノートを返さず、登録対象とも分離する", async () => {
  const store = storage();
  await store.put("drive:cache", {
    files: [
      {
        id: "doc",
        name: "議事録",
        mimeType: "application/vnd.google-apps.document",
      },
      {
        id: "pdf",
        name: "資料.pdf",
        mimeType: "application/pdf",
        folder: "team",
        body: "本文は返さない",
      },
      { id: "local", name: "秘密_L.md", mimeType: "text/markdown" },
    ],
  });
  const view = await automationView(
    { PROJECT_CONFIG: '{"projects":[]}' },
    store,
  );
  assert.deepEqual(
    view.sources.map((item) => item.id),
    ["doc"],
  );
  assert.deepEqual(view.unsupportedSources, [
    {
      id: "pdf",
      name: "資料.pdf",
      folder: "team",
      mimeType: "application/pdf",
    },
  ]);
  assert.equal(view.run, null);
});
function remote() {
  let items = [],
    writes = 0,
    lost = false,
    publicProject = false,
    failRead = false;
  return {
    get items() {
      return items;
    },
    get writes() {
      return writes;
    },
    set lost(value) {
      lost = value;
    },
    set public(value) {
      publicProject = value;
    },
    set failRead(value) {
      failRead = value;
    },
    async request(query, variables) {
      if (query.startsWith("mutation")) {
        writes++;
        items.push({
          id: "created",
          isArchived: false,
          content: { title: variables.input.title, body: variables.input.body },
        });
        if (lost) throw Error("response lost");
        return { addProjectV2DraftIssue: { projectItem: { id: "created" } } };
      }
      if (failRead) throw Error("read unavailable");
      return {
        viewer: { id: ownerId },
        node: {
          id: variables.project,
          owner: { id: ownerId },
          public: publicProject,
          items: {
            totalCount: items.length,
            nodes: items,
            pageInfo: { hasNextPage: false },
          },
        },
      };
    },
  };
}
test("GitHub作成を再取得で照合し、二重クリック・再起動でも同じ元情報を再登録しない", async () => {
  const store = storage(),
    api = remote();
  const result = await registerCandidate(
    store,
    "project",
    candidate,
    api.request,
  );
  assert.equal(result.phase, "confirmed");
  assert.equal(result.itemId, "created");
  assert.match(api.items[0].content.body, /期限: 2026-12-01/);
  await registerCandidate(store, "project", candidate, api.request);
  assert.equal(api.writes, 1);
});
test("作成後の応答消失は識別子で照合し、結果不明の不存在時にも再送しない", async () => {
  const store = storage(),
    api = remote();
  api.lost = true;
  assert.equal(
    (await registerCandidate(store, "project", candidate, api.request)).phase,
    "confirmed",
  );
  assert.equal(api.writes, 1);
  const missing = storage();
  await missing.put("automation:registration:project:source-hash", {
    operationId: "unknown",
    phase: "unknown",
  });
  assert.equal(
    (await registerCandidate(missing, "project", candidate, api.request)).phase,
    "unknown",
  );
  assert.equal(api.writes, 1);
});
test("ローカル登録履歴を失っても元情報IDから回収し、GitHub変更は上書きしない", async () => {
  const api = remote();
  await registerCandidate(storage(), "project", candidate, api.request);
  assert.equal(
    (await registerCandidate(storage(), "project", candidate, api.request))
      .phase,
    "confirmed",
  );
  api.items[0].content.title = "GitHubで変更したタイトル";
  assert.equal(
    (await registerCandidate(storage(), "project", candidate, api.request))
      .phase,
    "conflict",
  );
  assert.equal(api.writes, 1);
});
test("反映遅延で直後に見えない場合、次の照合で回収して再作成しない", async () => {
  const store = storage(),
    api = remote();
  let hide = true;
  const request = async (query, variables) => {
    const result = await api.request(query, variables);
    if (!query.startsWith("mutation") && api.writes && hide) {
      hide = false;
      result.node.items = {
        totalCount: 0,
        nodes: [],
        pageInfo: { hasNextPage: false },
      };
    }
    return result;
  };
  assert.equal(
    (await registerCandidate(store, "project", candidate, request)).phase,
    "unknown",
  );
  assert.equal(
    (await registerCandidate(store, "project", candidate, request)).phase,
    "confirmed",
  );
  assert.equal(api.writes, 1);
});
test("公開先・取得障害・保存障害では作成しない。同名既存項目も止める", async () => {
  const api = remote();
  api.public = true;
  await assert.rejects(
    registerCandidate(storage(), "project", candidate, api.request),
  );
  assert.equal(api.writes, 0);
  api.public = false;
  api.failRead = true;
  await assert.rejects(
    registerCandidate(storage(), "project", candidate, api.request),
  );
  assert.equal(api.writes, 0);
  api.failRead = false;
  await assert.rejects(
    registerCandidate(
      {
        get: async () => null,
        put: async () => {
          throw Error("disk");
        },
      },
      "project",
      candidate,
      api.request,
    ),
  );
  assert.equal(api.writes, 0);
  api.items.push({
    id: "existing",
    content: { title: candidate.title, body: "" },
  });
  assert.equal(
    (await registerCandidate(storage(), "project", candidate, api.request))
      .phase,
    "duplicate-review",
  );
  assert.equal(api.writes, 0);
});
test("ページネーションと件数を照合し、応答欠落や総数変更を拒否する", async () => {
  let calls = 0;
  const request = async (_query, variables) => {
    calls++;
    return {
      viewer: { id: ownerId },
      node: {
        id: "p",
        owner: { id: ownerId },
        public: false,
        items: {
          totalCount: 2,
          nodes: [{ id: variables.cursor ? "b" : "a" }],
          pageInfo: { hasNextPage: !variables.cursor, endCursor: "cursor" },
        },
      },
    };
  };
  assert.equal((await registrationInventory("p", request)).length, 2);
  assert.equal(calls, 2);
  await assert.rejects(
    registrationInventory("p", async () => ({
      viewer: { id: ownerId },
      node: {
        id: "p",
        owner: { id: ownerId },
        public: false,
        items: { totalCount: 3, nodes: [], pageInfo: { hasNextPage: false } },
      },
    })),
  );
});
const now = Date.parse("2026-11-30T03:00:00Z");
test("Driveの行位置・取得順の変化は判断を変えず、担当・期限・状態の変更は検知する", async () => {
  const fact = {
    taskKey: "fixture",
    text: "架空資料を確認",
    kind: "next",
    personal: true,
    owner: "本人",
    date: "2026-11-29",
    path: "担当 / Next Actions",
    due: null,
    index: 12,
  };
  const sources = ["b", "a"].map((id) => ({
    id,
    status: "read",
    facts: [{ ...fact }],
  }));
  const before = (await driveTaskCandidates(sources, now))[0];
  const moved = structuredClone(sources).reverse();
  moved.forEach((source) => {
    source.facts[0].index = 900;
  });
  const after = (await driveTaskCandidates(moved, now))[0];
  assert.equal(after.sourceVersion, before.sourceVersion);
  assert.equal(after.sourceUrl, before.sourceUrl);
  for (const change of [
    { owner: "別の担当" },
    { due: "2026-12-01" },
    { kind: "done" },
  ]) {
    const changed = structuredClone(moved);
    Object.assign(changed[1].facts[0], change);
    const result = (await driveTaskCandidates(changed, now))[0];
    assert.ok(!result || result.sourceVersion !== before.sourceVersion);
  }
});

test("実行履歴はCronの失敗・次回再照合を区別し、本文を保存せず最大48件を保持する", async () => {
  const store = storage(),
    api = remote();
  const env = {
    PROJECT_CONFIG: JSON.stringify({
      projects: [{ project: "project", mode: "production" }],
    }),
  };
  const send = async () => Response.json({ node_id: ownerId });
  await storeAutomationGrant(
    env,
    store,
    {
      access_token: "fixture",
      refresh_token: "fixture",
      scope: "project",
      expires_in: 28800,
      refresh_token_expires_in: 15897600,
    },
    send,
    now,
  );
  await store.put("automation:config", { enabled: true, project: "project" });
  await store.put(
    "automation:history",
    Array.from({ length: 48 }, () => ({ at: now - 1 })),
  );
  const collect = async () => ({
    candidates: [{ ...candidate, ready: true }],
    notice: [],
  });
  let failAfterCreate = true;
  const request = async (query, variables) => {
    const response = await api.request(query, variables);
    if (query.startsWith("mutation") && failAfterCreate) {
      api.failRead = true;
      throw Error("response lost");
    }
    return response;
  };
  await runTaskAutomation(env, store, { now, send, collect, request });
  let history = await store.get("automation:history");
  assert.equal(history.length, 48);
  assert.equal(history.at(-1).failed, true);
  assert.equal(history.at(-1).scheduled, true);
  assert.equal(history.at(-1).registrationsAttempted, 1);
  failAfterCreate = false;
  api.failRead = false;
  await runTaskAutomation(env, store, {
    now: now + 3600000,
    send,
    collect,
    request,
  });
  history = await store.get("automation:history");
  assert.equal(history.at(-1).retriesAttempted, 1);
  assert.equal(history.at(-1).retriesResolved, 1);
  assert.equal(history.at(-1).registrationsAttempted, 0);
  assert.equal(api.writes, 1);
  assert.equal(JSON.stringify(history).includes(candidate.evidence), false);
});
test("継続調査は再起動後も進み、候補が登録可能でもGitHubへ書き込まない", async () => {
  const store = storage();
  const send = async (url, options) => {
    assert.equal(options?.method, undefined);
    return Response.json({ node_id: ownerId });
  };
  await storeAutomationGrant(
    {},
    store,
    {
      access_token: "fixture",
      refresh_token: "fixture",
      scope: "project",
      expires_in: 28800,
      refresh_token_expires_in: 15897600,
    },
    send,
    now,
  );
  const config = {
    enabled: true,
    project: "project",
    driveMode: "all",
    revision: "v1",
  };
  await store.put("automation:config", config);
  await store.put("automation:run", {
    configRevision: "v1",
    lastAttempt: now - 1000,
    candidates: [],
    nextScanAt: now,
    continuationBatches: 0,
  });
  let calls = 0;
  const collect = async () => {
    calls++;
    return {
      notice: [],
      candidates: [{ ...candidate, ready: true }],
      progress: { checked: 3, total: 6 },
    };
  };
  const first = await continueAutomationScan({}, store, { now, send, collect });
  assert.equal(first.nextScanAt, now + 60000);
  assert.equal(first.lastAttempt, now - 1000);
  assert.deepEqual(first.candidates, []);
  assert.equal(
    (await store.list({ prefix: "automation:registration:" })).size,
    0,
  );
  assert.equal(
    await continueAutomationScan({}, store, {
      now: now + 59999,
      send,
      collect,
    }),
    null,
  );
  assert.equal(calls, 1);
  const done = await continueAutomationScan({}, store, {
    now: now + 60000,
    send,
    collect: async () => ({
      notice: [],
      candidates: [],
      progress: { checked: 6, total: 6, read: 5 },
    }),
  });
  assert.equal(done.nextScanAt, null); // 失敗資料を無制限に再試行しない。
  await store.put("automation:run", { ...first, nextScanAt: now + 120000 });
  const failed = await continueAutomationScan({}, store, {
    now: now + 120000,
    send,
    collect: async () => {
      throw Error("private upstream detail");
    },
  });
  assert.equal(failed.nextScanAt, null);
  assert.ok(failed.error);
  assert.doesNotMatch(failed.error, /private/);
  await store.put("automation:config", { ...config, enabled: false });
  assert.equal(
    await continueAutomationScan({}, store, {
      now: now + 180000,
      send,
      collect,
    }),
    null,
  );
});

test("継続調査は設定変更・認可喪失時に進めず、上限で自動継続を止める", async () => {
  const store = storage();
  const config = { enabled: true, driveMode: "all", revision: "v1" };
  await store.put("automation:config", config);
  await store.put("automation:run", { configRevision: "old", nextScanAt: now });
  assert.equal(
    await continueAutomationScan({}, store, {
      now,
      collect: () => assert.fail(),
    }),
    null,
  );
  await store.put("automation:run", { configRevision: "v1", nextScanAt: now });
  const failed = await continueAutomationScan({}, store, {
    now,
    collect: () => assert.fail(),
  });
  assert.ok(failed.error);
  assert.equal(failed.nextScanAt, null);
  const send = async () => Response.json({ node_id: ownerId });
  await storeAutomationGrant(
    {},
    store,
    {
      access_token: "fixture",
      refresh_token: "fixture",
      scope: "project",
      expires_in: 28800,
      refresh_token_expires_in: 15897600,
    },
    send,
    now,
  );
  await store.put("automation:run", {
    configRevision: "v1",
    nextScanAt: now,
    continuationBatches: 66,
  });
  const capped = await continueAutomationScan({}, store, {
    now,
    send,
    collect: async () => ({ notice: [], progress: { checked: 1, total: 200 } }),
  });
  assert.equal(capped.nextScanAt, null);
});
test("画面ログインが残っていても専用認可なしでは自動登録しない", async () => {
  const store = storage();
  await store.put("automation:config", { enabled: true, project: "p" });
  await store.put("session", {
    owner: ownerId,
    expires: now + 3_600_000,
    lastActivity: now - 1_800_000,
    generation: "1",
  });
  let called = false;
  const result = await runTaskAutomation({}, store, {
    now,
    collect: async () => {
      called = true;
      return { candidates: [], notice: [] };
    },
  });
  assert.equal(called, false);
  assert.match(result.error, /再認可/);
});
test("メールの明確な依頼だけを選び、受付済み・古い情報・保留を自動登録しない", async () => {
  const group = {
    caseKey: "case",
    label: "案件",
    caseState: { status: "open" },
    currentSources: [
      {
        accountId: "a",
        messageId: "m",
        title: "書類提出",
        suggestion: { hasReceiptStatement: false },
      },
    ],
    proposalTimings: [
      {
        accountId: "a",
        messageId: "m",
        kind: "deadline",
        confirmed: true,
        date: "2026-12-01",
        action: "履歴書を提出する",
        evidence: "提出期限",
      },
    ],
    entries: [{ accountId: "a", sourceStale: false, contentLimited: false }],
    latestAt: "2026-11-30T00:00:00Z",
  };
  const home = {
    accounts: [{ id: "a", email: "fixture@example.test" }],
    groups: [group],
  };
  assert.equal((await mailTaskCandidates(home, ["a"], now))[0].ready, true);
  group.proposalTimings[0].messageId = "older";
  assert.equal((await mailTaskCandidates(home, ["a"], now))[0].ready, false);
  group.proposalTimings[0].messageId = "m";
  group.currentSources[0].suggestion.hasReceiptStatement = true;
  assert.equal((await mailTaskCandidates(home, ["a"], now))[0].ready, false);
  group.caseState.status = "hold";
  assert.equal((await mailTaskCandidates(home, ["a"], now)).length, 0);
});
test("Driveは本人の明記された次作業だけ。後日の完了・矛盾・担当不明・読取不足を除く", async () => {
  const fact = {
    text: "原稿を修正する",
    taskKey: "原稿",
    kind: "next",
    personal: true,
    date: "2026-11-30",
    path: "本人/Next Action",
  };
  const source = { id: "doc", status: "read", checks: [], facts: [fact] };
  assert.equal((await driveTaskCandidates([source], now))[0].ready, true);
  source.checks = [{ message: "partial" }];
  assert.equal((await driveTaskCandidates([source], now))[0].ready, false);
  source.checks = [];
  source.facts.push({ ...fact, kind: "done" });
  assert.equal((await driveTaskCandidates([source], now))[0].ready, false);
  source.facts = [{ ...fact, personal: false }];
  assert.equal((await driveTaskCandidates([source], now)).length, 0);
});
test("専用認可なしのCronは資料取得・GitHub書込みをせず、停止は接続消失後も可能", async () => {
  const store = storage();
  await store.put("automation:config", { enabled: true, project: "p" });
  let called = false;
  const result = await runTaskAutomation({}, store, {
    now,
    collect: async () => {
      called = true;
      throw Error("unexpected");
    },
  });
  assert.equal(called, false);
  assert.match(result.error, /再認可/);
  await stopAutomation(store);
  assert.equal((await store.get("automation:config")).enabled, false);
});

test("ログインなしの毎時実行で100件より後の候補へ進み、再起動後も二重登録しない", async () => {
  const store = storage(),
    api = remote();
  const env = {
    PROJECT_CONFIG: JSON.stringify({
      projects: [{ project: "project", mode: "production" }],
    }),
  };
  const send = async () => Response.json({ node_id: ownerId });
  await storeAutomationGrant(
    env,
    store,
    {
      access_token: "fixture",
      refresh_token: "fixture",
      scope: "project",
      expires_in: 28800,
      refresh_token_expires_in: 15897600,
    },
    send,
    now,
  );
  await store.put("automation:config", { enabled: true, project: "project" });
  const candidates = [
    ...Array.from({ length: 100 }, (_, i) => ({
      ...candidate,
      id: "review-" + i,
      ready: false,
    })),
    { ...candidate, ready: true },
  ];
  const collect = async () => ({ candidates, notice: [] });
  const first = await runTaskAutomation(env, store, {
    now,
    send,
    collect,
    request: api.request,
  });
  assert.equal(first.nextCandidateOffset, 100);
  assert.equal(api.writes, 0);
  await runTaskAutomation(env, store, {
    now: now + 3600000,
    send,
    collect,
    request: api.request,
  });
  assert.equal(api.writes, 1);
  await runTaskAutomation(env, store, {
    now: now + 7200000,
    send,
    collect,
    request: api.request,
  });
  assert.equal(api.writes, 1);
  assert.equal(await store.get("session"), undefined);
});

test("手動実行とCronの秒の揺れで次の毎時処理を飛ばさず、同じ時間帯の重複起動を止める", async () => {
  const store = storage();
  const env = {
    PROJECT_CONFIG: JSON.stringify({
      projects: [{ project: "project", mode: "production" }],
    }),
  };
  const start = Date.parse("2026-12-03T03:00:50Z");
  const send = async () => Response.json({ node_id: ownerId });
  await storeAutomationGrant(
    env,
    store,
    {
      access_token: "fixture",
      refresh_token: "fixture",
      scope: "project",
      expires_in: 28800,
      refresh_token_expires_in: 15897600,
    },
    send,
    start,
  );
  await store.put("automation:config", { enabled: true, project: "project" });
  let reads = 0;
  const collect = async () => {
    reads++;
    return { candidates: [], notice: [] };
  };
  const run = (at, force = false) =>
    runTaskAutomation(env, store, {
      now: Date.parse(at),
      force,
      send,
      collect,
    });
  await run("2026-12-03T03:00:50Z");
  await run("2026-12-03T03:00:51Z");
  assert.equal(reads, 1, "Cronの同時間帯の重複は実行しない");
  await run("2026-12-03T03:33:00Z", true);
  await run("2026-12-03T03:33:10Z", true);
  assert.equal(reads, 2, "手動の二重操作は1分抑制する");
  await run("2026-12-03T04:00:42Z");
  assert.equal(reads, 3, "前Cronから60分未満でも次の時間帯を実行する");
  assert.equal(
    (await store.get("automation:run")).lastScheduledAttempt,
    Date.parse("2026-12-03T04:00:42Z"),
  );
  const failed = await runTaskAutomation(env, store, {
    now: Date.parse("2026-12-03T05:00:42Z"),
    send,
    collect: async () => {
      throw Error("fixture failure");
    },
  });
  assert.ok(failed.error);
  assert.equal(failed.lastScheduledAttempt, Date.parse("2026-12-03T05:00:42Z"));
  assert.equal(
    failed.lastScheduledSuccess,
    Date.parse("2026-12-03T04:00:42Z"),
    "失敗を成功時刻へ書き込まない",
  );
  await run("2026-12-03T05:33:00Z", true);
  assert.equal(
    (await store.get("automation:run")).lastScheduledSuccess,
    failed.lastScheduledSuccess,
    "手動復旧をCron成功と扱わない",
  );
});

test("新規候補が多くても一覧外の結果不明記録を毎回照合する", async () => {
  const store = storage(),
    api = remote();
  const env = {
    PROJECT_CONFIG: JSON.stringify({
      projects: [{ project: "project", mode: "production" }],
    }),
  };
  const send = async () => Response.json({ node_id: ownerId });
  await storeAutomationGrant(
    env,
    store,
    {
      access_token: "fixture",
      refresh_token: "fixture",
      scope: "project",
      expires_in: 28800,
      refresh_token_expires_in: 15897600,
    },
    send,
    now,
  );
  await store.put("automation:config", { enabled: true, project: "project" });
  await store.put("automation:registration:project:orphan", {
    project: "project",
    candidateId: "orphan",
    operationId: "fixture-id",
    title: "不明",
    body: "不明",
    phase: "unknown",
    createdAt: now - 3600000,
  });
  api.items.push({
    id: "existing",
    content: { title: candidate.title, body: "" },
  });
  const result = await runTaskAutomation(env, store, {
    now,
    send,
    request: api.request,
    collect: async () => ({
      notice: [],
      candidates: Array.from({ length: 6 }, (_, i) => ({
        ...candidate,
        id: "new-" + i,
        ready: true,
      })),
    }),
  });
  assert.equal(
    result.candidates.filter((x) => x.phase === "duplicate-review").length,
    4,
  );
  assert.equal(
    (await store.get("automation:registration:project:orphan")).lastCheckedAt,
    now,
  );
  assert.equal(api.writes, 0);
});
