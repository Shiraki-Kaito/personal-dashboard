import test from 'node:test';
import assert from 'node:assert/strict';
import {createBackup,backupPlan,restoreBackup} from '../src/backup.js';
import {documentRestoreEntries} from '../src/backup-documents.js';
import {noteDrafts} from '../src/note-drafts.js';
import {exportProgressReports} from '../src/progress-reports.js';
import {assertBackupEnvelope} from '../public/backup-format.js';
const env={PROJECT_CONFIG:JSON.stringify({projects:[{project:'p',status_field:'s',due_field:'d'}]}),DRIVE_CONFIG:JSON.stringify({folderId:'root',includeSubfolders:true})};
function memory(){const values=new Map();const s={get:async k=>structuredClone(values.get(k)),put:async(k,v)=>values.set(k,structuredClone(v)),list:async({prefix})=>new Map([...values].filter(([k])=>k.startsWith(prefix))),transaction:async fn=>{const before=structuredClone(values);try{return await fn(s);}catch(e){values.clear();for(const [k,v] of before)values.set(k,v);throw e;}}};return {s,values};}
function documents(){const now='2026-12-10T00:00:00Z',period={startDate:'2026-12-03',endDate:'2026-12-10'};return {noteDrafts:{format:'personal-dashboard-note-drafts',version:1,exportedAt:now,records:[{id:crypto.randomUUID(),scope:'["test","notes","",""]',path:'a.md',commit:'a'.repeat(40),text:'保存した本文',updatedAt:now}]},progressReports:{format:'personal-dashboard-progress',version:1,scope:'root:true',exportedAt:now,records:['draft','final'].map(status=>({id:crypto.randomUUID(),scope:'root:true',revision:crypto.randomUUID(),status,generatedAt:now,updatedAt:now,...(status==='final'?{finalizedAt:now,archivedAt:now}:{}),request:{kind:'personal',reporter:'試験',reportDate:'2026-12-10',teams:['team'],sources:[],aliases:[],folders:[]},period,sources:[],checks:[],results:[{team:{path:'team',name:'試験'},text:'編集済み本文',items:[],checks:[],community:{},baseline:{kind:'none'},comparison:{previousOnly:[]},period}]}))}};}
async function fixture(){const f=memory();const docs=documents();for(const [k,v] of await documentRestoreEntries(docs))await f.s.put(k,v);return {...f,docs};}
test('総合v4は下書き・確定版・整理済み報告を保持し、旧v3も復元可能',async()=>{const f=await fixture();const backup=await createBackup(env,f.s);assertBackupEnvelope(backup);assert.equal(backup.version,4);const target=memory();const plan=await backupPlan(env,target.s,backup);assert.equal(plan.noteDrafts,1);assert.equal(plan.progressReports,2);await restoreBackup(env,target.s,backup,plan.checksum);assert.deepEqual((await noteDrafts(target.s,{action:'draftExport'})).records,backup.documents.noteDrafts.records);const restored=await exportProgressReports(target.s,'root:true');assert.deepEqual(restored.records.map(({revision,...r})=>r),backup.documents.progressReports.records.map(({revision,...r})=>r));const before=structuredClone(target.values);await assert.rejects(restoreBackup(env,target.s,backup,plan.checksum));assert.deepEqual(target.values,before);const old={...backup,version:3};delete old.documents;assert.equal((await backupPlan(env,memory().s,old)).documentCoverage,false);});
test('不正下書き・欠けた報告本文は総合保存と復元を停止する',async()=>{const f=await fixture();const backup=await createBackup(env,f.s);backup.documents.noteDrafts.records[0].path='private_L.md';const target=memory();await assert.rejects(backupPlan(env,target.s,backup));assert.equal(target.values.size,0);const part=[...f.values.keys()].find(k=>k.includes(':part:'));f.values.delete(part);await assert.rejects(createBackup(env,f.s));});
test('v4の保存範囲欠落を成功扱いせず、既存下書きを上書きしない',async()=>{const f=await fixture();const backup=await createBackup(env,f.s);const broken=structuredClone(backup);delete broken.documents;await assert.rejects(backupPlan(env,memory().s,broken));const target=memory();for(const [k,v] of await documentRestoreEntries({noteDrafts:backup.documents.noteDrafts,progressReports:null}))await target.s.put(k,v);assert.ok((await backupPlan(env,target.s,backup)).conflicts.length);});

 test('表示分類も復元し、既存設定・範囲外Projectは拒否する',async()=>{
  const f=await fixture();await f.s.put('task-board:p',{projectId:'p',revision:'old',records:[{id:'a',group:'学校',lane:'waiting',focus:false}]});
  const backup=await createBackup(env,f.s),target=memory();assertBackupEnvelope(backup);
  const plan=await backupPlan(env,target.s,backup);await restoreBackup(env,target.s,backup,plan.checksum);
  assert.deepEqual((await target.s.get('task-board:p')).records,backup.taskPresentation[0].records);
  assert.notEqual((await target.s.get('task-board:p')).revision,'old');
  await assert.rejects(restoreBackup(env,target.s,backup,plan.checksum));
  backup.taskPresentation[0].projectId='other';await assert.rejects(backupPlan(env,memory().s,backup));
 });
