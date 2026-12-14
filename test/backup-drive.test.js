import test from "node:test";
import assert from "node:assert/strict";
import {
  backupDriveConnect,
  disconnectBackupDrive,
  backupDriveToken,
} from "../src/backup-drive-auth.js";
import {
  createBackupFolder,
  createBackupDriveDestination,
} from "../src/backup-drive.js";
import {
  runScheduledBackup,
  openScheduledBackup,
} from "../src/scheduled-backup.js";
import { backupPlan, restoreBackup } from "../src/backup.js";
import { ownerId } from "../src/github.js";
const env = {
  GOOGLE_CLIENT_ID: "123-fixture.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "fixture",
  AUTOMATIC_BACKUP_ENABLED: "true",
  BACKUP_ENCRYPTION_KEY: btoa("a".repeat(32)),
};
const email = "backup-owner@example.test";
const scope =
  "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email";
test('認可は開始したセッションに限定し、共有ドライブ・別所有者を拒否する',async()=>{
 const f=fixture();
 const response=await backupDriveConnect(new Request('https://unit.test/auth/backup/start',{method:'POST'}),env,f.storage,{key:'one'},f.send);
 const state=new URL((await response.json()).authorizationUrl).searchParams.get('state');
 await assert.rejects(backupDriveConnect(new Request('https://unit.test/auth/google/callback?code=x&state='+state),env,f.storage,{key:'other'},f.send));
 assert.equal(f.calls.length,0);
 await connect(f);const folder=await createBackupFolder(env,f.storage,f.send);
 const original=structuredClone(f.files.get(folder.id));
 for(const change of [{driveId:'shared-drive'},{owners:[{me:false,emailAddress:email}]},{trashed:true}]){
  f.files.set(folder.id,{...original,...change});
  await assert.rejects(createBackupDriveDestination(env,f.storage,f.send));
 }
});
test('保存件数は全ページを照合し、重複ページを成功にしない',async()=>{
 const f=fixture();await connect(f);await createBackupFolder(env,f.storage,f.send);
 let pages=0;
 const paged=async(url,options)=>{
  const parsed=new URL(url);
  if(parsed.pathname==='/drive/v3/files' && !options.method){
   pages++;
   return parsed.searchParams.has('pageToken')?Response.json({files:[{id:'last',ownedByMe:true,shared:false,name:'backup-2026-12-14T08-00-00.123Z.json',mimeType:'application/json',appProperties:{backupPurpose:'personal-dashboard-encrypted-backup-v1'}}]}):Response.json({files:Array.from({length:100},(_,i)=>({id:'item_'+i})),nextPageToken:'next'});
  }
  return f.send(url,options);
 };
 const destination=await createBackupDriveDestination(env,f.storage,paged);
 const rows=(await destination.list()).objects;assert.equal(rows.length,101);assert.equal(rows.at(-1).managed,true);assert.equal(rows[0].managed,false);assert.equal(pages,2);
 const duplicate=async(url,options)=>new URL(url).pathname==='/drive/v3/files'?Response.json({files:[{id:'duplicate'}],nextPageToken:'same'}):f.send(url,options);
 await assert.rejects((await createBackupDriveDestination(env,f.storage,duplicate)).list());
});
function fixture() {
  const values = new Map(),
    files = new Map(),
    payloads = new Map(),
    calls = [];
  let nextId = 0;
  const storage = {
    get: async (k) => structuredClone(values.get(k)),
    put: async (k, v) => values.set(k, structuredClone(v)),
    delete: async (k) => values.delete(k),
    list: async ({ prefix }) =>
      new Map([...values].filter(([key]) => key.startsWith(prefix))),
    transaction: async (f) => f(storage),
  };
  const state = {
    shared: false,
    loseUpload: false,
    readFailure: false,
    wrongIdentity: false,
  };
  const send = async (url, options = {}) => {
    url = new URL(url);
    calls.push({ path: url.pathname, method: options.method || "GET" });
    if (url.pathname === "/token")
      return Response.json({
        access_token: "fixture",
        refresh_token: "fixture-refresh",
        expires_in: 3600,
        scope,
      });
    if (url.pathname.endsWith("/userinfo"))
      return Response.json({
        id: state.wrongIdentity ? "other" : "owner",
        email,
        verified_email: true,
      });
    if (url.pathname.endsWith("/generateIds"))
      return Response.json({ ids: ["file_" + ++nextId] });
    if (url.pathname === "/drive/v3/files" && options.method === "POST") {
      const item = JSON.parse(options.body);
      files.set(item.id, {
        ...item,
        shared: false,
        trashed: false,
        owners: [{ me: true, emailAddress: email }],
      });
      return Response.json({ id: item.id });
    }
    if (url.pathname === "/drive/v3/files")
      return Response.json({
        files: [...files.values()]
          .filter((f) => f.mimeType === "application/json")
          .map(({ id }) => ({ id })),
        incompleteSearch: false,
      });
    if (url.pathname === "/upload/drive/v3/files") {
      const parts = options.body.split("\r\n\r\n");
      const item = JSON.parse(parts[1].split("\r\n--")[0]);
      const data = parts[2].split("\r\n--")[0];
      files.set(item.id, {
        ...item,
        shared: false,
        trashed: false,
        owners: [{ me: true, emailAddress: email }],
        size: String(new TextEncoder().encode(data).length),
      });
      payloads.set(item.id, data);
      if (state.loseUpload) throw Error("response lost");
      return Response.json({ id: item.id });
    }
    const id = url.pathname.split("/").at(-1),
      item = files.get(id);
    if (!item) return new Response("", { status: 404 });
    if (url.searchParams.get("alt") === "media") {
      if (state.readFailure) throw Error("read failed");
      return new Response(payloads.get(id));
    }
    return Response.json({ ...item, shared: state.shared || item.shared });
  };
  return { storage, files, payloads, calls, state, send };
}
async function connect(f) {
  const session = { key: "session" };
  const response = await backupDriveConnect(
    new Request("https://unit.test/auth/backup/start", { method: "POST" }),
    env,
    f.storage,
    session,
    f.send,
  );
  const url = new URL((await response.json()).authorizationUrl);
  assert.equal(url.searchParams.get("scope"), scope);
  assert.ok(url.searchParams.get("code_challenge"));
  const callback = new Request(
    "https://unit.test/auth/google/callback?code=fixture&state=" +
      url.searchParams.get("state"),
  );
  assert.equal(
    (await backupDriveConnect(callback, env, f.storage, session, f.send))
      .status,
    303,
  );
  await assert.rejects(
    backupDriveConnect(callback, env, f.storage, session, f.send),
  );
}
test("Drive専用認可→本人専用フォルダ→暗号化保存→復号→空の保存先への復旧", async () => {
  const f = fixture();
  await connect(f);
  await createBackupFolder(env, f.storage, f.send);
  const recoveryEnv = {
    PROJECT_CONFIG: JSON.stringify({
      projects: [{ project: "p", status_field: "s", due_field: "d" }],
    }),
  };
  const backup = {
    version: 3,
    ownerId,
    scope: {
      projects: [{ project: "p", status_field: "s", due_field: "d" }],
      drive: null,
    },
    tasks: [],
    drive: null,
    agenda: [],
    automation: {
      config: {
        project: "p",
        accountIds: ["fixture"],
        sourceIds: [],
        reporter: "",
        driveScope: null,
      },
      records: [
        {
          project: "p",
          candidateId: "a".repeat(64),
          operationId: "12345678-1234-1234-1234-123456789012",
          title: "架空タスク",
          body: "架空の根拠",
          createdAt: 1,
        },
      ],
    },
  };
  const now = Date.now();
  await runScheduledBackup(
    env,
    f.storage,
    now,
    async () => backup,
    (e, s) => createBackupDriveDestination(e, s, f.send),
  );
  assert.equal(
    (await f.storage.get("security:scheduledBackup")).lastSuccess,
    now,
  );
  assert.equal(f.payloads.size, 1);
  const decoded = await openScheduledBackup(
    [...f.payloads.values()][0],
    env.BACKUP_ENCRYPTION_KEY,
  );
  const target = fixture().storage,
    plan = await backupPlan(recoveryEnv, target, decoded);
  assert.equal(
    (await restoreBackup(recoveryEnv, target, decoded, plan.checksum)).restored,
    2,
  );
  assert.equal((await target.get("automation:config")).enabled, false);
  assert.equal(
    (await target.get("automation:registration:p:" + "a".repeat(64))).phase,
    "unknown",
  );
  assert.equal(
    f.calls.some((c) => ["DELETE", "PATCH"].includes(c.method)),
    false,
  );
  await createBackupFolder(env, f.storage, f.send);
  assert.equal(
    f.calls.filter((c) => c.path === "/drive/v3/files" && c.method === "POST")
      .length,
    1,
  );
});
test("共有されたフォルダには保存せず、認可解除後も停止する", async () => {
  const f = fixture();
  await connect(f);
  await createBackupFolder(env, f.storage, f.send);
  f.state.shared = true;
  await assert.rejects(createBackupDriveDestination(env, f.storage, f.send));
  assert.equal(f.payloads.size, 0);
  await disconnectBackupDrive(f.storage);
  await assert.rejects(backupDriveToken(env, f.storage, f.send));
  assert.ok(await f.storage.get("backup:folder"));
});
test("作成応答喪失と読取障害の後は同じDriveファイルを照合し重複保存しない", async () => {
  const f = fixture();
  await connect(f);
  await createBackupFolder(env, f.storage, f.send);
  f.state.loseUpload = true;
  f.state.readFailure = true;
  const now = Date.now(),
    factory = (e, s) => createBackupDriveDestination(e, s, f.send);
  await runScheduledBackup(
    env,
    f.storage,
    now,
    async () => ({ synthetic: true }),
    factory,
  );
  assert.ok((await f.storage.get("security:scheduledBackup")).pending);
  f.state.readFailure = false;
  await runScheduledBackup(
    env,
    f.storage,
    now + 3600000,
    async () => ({ synthetic: true }),
    factory,
  );
  assert.equal(
    (await f.storage.get("security:scheduledBackup")).lastSuccess,
    now,
  );
  assert.equal(
    f.calls.filter((c) => c.path === "/upload/drive/v3/files").length,
    1,
  );
});
test("更新で別アカウントになった場合は認可を無効化して保存しない", async () => {
  const f = fixture();
  await connect(f);
  const credential = await f.storage.get("backup:credential");
  await f.storage.put("backup:credential", { ...credential, expires: 0 });
  f.state.wrongIdentity = true;
  await assert.rejects(backupDriveToken(env, f.storage, f.send));
  assert.equal((await f.storage.get("backup:credential")).invalid, true);
});
