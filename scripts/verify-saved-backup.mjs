// 実バックアップを外部通信のない独立SQLiteへ復元する。鍵は標準入力限定。
import "./check-runtime.mjs";
import { open, mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { openScheduledBackup } from "../src/scheduled-backup.js";
const source = `
import worker,{Dashboard} from './src/worker.js';
import {backupPlan,restoreBackup} from './src/backup.js';
import {noteDrafts} from './src/note-drafts.js';
import {previewProgressRestore,restoreProgressReports,exportProgressReports} from './src/progress-reports.js';
export class OfflineRecovery extends Dashboard {
 // 検証用バンドルにだけ存在する。実Workerへ復元RPCや認証迂回を追加しない。
 alarm(){} // ローカルでも外部処理を起動させない。
 runScheduled(){throw Error('Offline scheduled execution prohibited');}
 async restore(serialized){
  const backup=JSON.parse(serialized);
  if((await this.ctx.storage.list()).size)throw Error('Destination is not empty');
  const env={PROJECT_CONFIG:JSON.stringify({projects:backup.scope.projects})};
  if(backup.scope.drive){const [folderId,subfolders]=backup.scope.drive.split(':');env.DRIVE_CONFIG=JSON.stringify({folderId,includeSubfolders:subfolders==='true'});}
  // オフライン検証用の識別情報だけ。資格情報は作らず、実接続済みとは扱わない。
  await this.ctx.storage.put('agenda:accounts',(backup.agenda||[]).map(item=>item.account));
  const plan=await backupPlan(env,this.ctx.storage,backup);
  const result=await restoreBackup(env,this.ctx.storage,backup,plan.checksum);
  let documentsMatched=null;
  if(backup.version>=4){
   const notes=await noteDrafts(this.ctx.storage,{action:'draftExport'});
   const canonical=records=>JSON.stringify(records.map(({revision,...record})=>record).sort((a,b)=>a.id.localeCompare(b.id)));
   if(canonical(notes.records)!==canonical(backup.documents.noteDrafts.records))throw Error('Draft content mismatch');
   if(backup.documents.progressReports){
    const reports=await exportProgressReports(this.ctx.storage,backup.documents.progressReports.scope);
    if(canonical(reports.records)!==canonical(backup.documents.progressReports.records))throw Error('Report content mismatch');
   }
   documentsMatched=true;
  }
  return JSON.stringify({restored:result.restored,documentsMatched,noteDrafts:plan.noteDrafts,progressReports:plan.progressReports,driveFiles:plan.driveFiles,agendaMessages:plan.agendaMessages,agendaAccounts:plan.agendaAccounts,automationRecords:plan.automationRecords,kitAssignments:plan.kitAssignments,kitHeld:backup.automation?.kit?.verification?.unresolvedIdentityCount??null});
 }
 async supplemental(serialized){
  const {notes,reports}=JSON.parse(serialized);
  const result={};
  if(notes){const restored=await noteDrafts(this.ctx.storage,{action:'draftRestore',backup:notes,confirmed:true});result.noteDrafts=restored.added.length;}
  if(reports){const plan=await previewProgressRestore(this.ctx.storage,reports.scope,reports);const restored=await restoreProgressReports(this.ctx.storage,reports.scope,{backup:reports,confirm:true,checksum:plan.checksum,expectedRevision:plan.expectedRevision});result.progressReports=restored.restored;}
  return JSON.stringify(result);
 }
 async safety(){
  const entries=[...await this.ctx.storage.list()];
  const configuration=await this.ctx.storage.get('automation:config');
  return JSON.stringify({automationDisabled:!configuration?.enabled&&!configuration?.kitEnabled,registrationResultsUnknown:entries.filter(([key])=>key.startsWith('automation:registration:')).every(([,value])=>value.phase==='unknown'),credentialsAbsent:!entries.some(([key])=>/(credential|token|connection|session|flow)/i.test(key))});
 }
 async fingerprint(){
  const entries=[...await this.ctx.storage.list()];
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(entries)));
  return JSON.stringify({count:entries.length,hash:[...new Uint8Array(bytes)].map(v=>v.toString(16).padStart(2,'0')).join('')});
 }
}
export default worker;
`;
let app, stub,
  stage = "input";
try {
  const [input, directory, notesFile, reportsFile, ...extra] = process.argv.slice(2);
  if (!input || !directory || extra.length || Boolean(notesFile)!==Boolean(reportsFile) || process.stdin.isTTY)
    throw Error();
  let secret = "";
  for await (const chunk of process.stdin) {
    secret += chunk.toString("utf8");
    if (secret.length > 100) throw Error();
  }
  const handle = await open(input, "r");
  let encrypted;
  try {
    const buffer = Buffer.alloc(12 * 1024 * 1024 + 1);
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
    if (total >= buffer.length) throw Error();
    encrypted = buffer.subarray(0, total).toString("utf8");
  } finally {
    await handle.close();
  }
  const started = performance.now();
  stage = "decrypt";
  const backup = await openScheduledBackup(encrypted, secret.trim());
  secret = "";
  const supplemental = {};
  for (const [name,file] of [['notes',notesFile],['reports',reportsFile]]) {
    if (!file) continue;
    const value=await readFile(file);
    if(value.length>8*1024*1024)throw Error();
    supplemental[name]=JSON.parse(value.toString('utf8'));
  }
  await mkdir(directory, { recursive: false, mode: 0o700 });
  stage = "build";
  const bundle = await build({
    stdin: { contents: source, resolveDir: process.cwd() },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    external: ["cloudflare:workers"],
  });
  let externalCalls = 0;
  const boot = () =>
    new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: bundle.outputFiles[0].text,
        compatibilityDate: "2026-11-10",
        durableObjects: {
          DASHBOARD: { className: "OfflineRecovery", useSQLite: true },
        },
        bindings:{PUBLIC_ORIGIN:'https://offline-recovery.test'},
        resourcePersistencePath: path.join(directory, "sqlite"),
        outboundService: () => {
          externalCalls++;
          return new Response("Blocked", { status: 503 });
        },
      }),
    );
  const target = async () => {
    const ns = await app.getDurableObjectNamespace("DASHBOARD");
    const id = ns.idFromName("owner");
    try { return await ns.get(id); }
    finally { id[Symbol.dispose]?.(); ns[Symbol.dispose]?.(); }
  };
  stage = "boot";
  app = boot();
  stub = await target();
  stage = "restore";
  const result = JSON.parse(await stub.restore(JSON.stringify(backup)));
  stage = "supplemental";
  const extraResult = JSON.parse(await stub.supplemental(JSON.stringify(supplemental)));
  const safety=JSON.parse(await stub.safety());
  if(Object.values(safety).some(value=>value!==true))throw Error();
  stage = "fingerprint";
  const before = JSON.parse(await stub.fingerprint());
  stage = "restart";
  stub[Symbol.dispose]?.();
  stub = null;
  await app.dispose();
  app = boot();
  stub = await target();
  stage = "compare";
  const after = JSON.parse(await stub.fingerprint());
  if (externalCalls !== 0) {
    stage = "external-call";
    throw Error();
  }
  if (before.count !== after.count) {
    stage = "count-mismatch";
    throw Error();
  }
  if (before.hash !== after.hash) {
    stage = "hash-mismatch";
    throw Error();
  }
  stage = "overwrite";
  let overwriteRejected = false;
  try {
    await stub.restore(JSON.stringify(backup));
  } catch {
    overwriteRejected = true;
  }
  if (!overwriteRejected) throw Error();
  stage = "application-authorization";
  const denied=[];
  for(const route of ['home','agenda','drive','notes','automation','backup']){
    const response=await app.dispatchFetch('https://offline-recovery.test/api/'+route);
    if(response.status!==401)throw Error();
    denied.push(route);
  }
  const login=await app.dispatchFetch('https://offline-recovery.test/');
  if(login.status!==200||!(await login.text()).includes('GitHubでログイン'))throw Error();
  if(externalCalls!==0)throw Error();
  if(await readFile(input,'utf8')!==encrypted)throw Error();
  for(const [name,file] of [['notes',notesFile],['reports',reportsFile]]) {
    if(file && JSON.stringify(JSON.parse(await readFile(file,'utf8')))!==JSON.stringify(supplemental[name]))throw Error();
  }
  const report = {
    ...result,
    ...extraResult,
    safety,
    applicationBootVerified:true,
    sourceFilesUnchanged:true,
    unauthenticatedApisDenied:denied,
    backupCreatedAt: Number.isFinite(Date.parse(backup.createdAt))
      ? new Date(backup.createdAt).toISOString() : null,
    persistedEntries: after.count,
    restartVerified: true,
    overwriteRejected,
    externalCalls,
    elapsedMs: Math.round(performance.now() - started),
    checkedAt: new Date().toISOString(),
    limitation:
      "Offline data restore only; production reconnection and incident RTO are not verified",
  };
  await writeFile(
    path.join(directory, "verification.json"),
    JSON.stringify(report, null, 2),
    { flag: "wx", mode: 0o600 },
  );
  console.log(JSON.stringify(report));
} catch {
  console.error(
    "分離した復旧検証に失敗しました（" +
      stage +
      "）。形式・鍵・空の保存先・復元対象を確認してください。元データは変更していません。",
  );
  process.exitCode = 1;
} finally {
  stub?.[Symbol.dispose]?.();
  if (app) await app.dispose();
}
