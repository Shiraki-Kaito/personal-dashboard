
import test from "node:test";
import assert from "node:assert/strict";
import {ownerId} from "../src/github.js";
import {followDeadline,duePolicy} from "../src/automation-fields.js";
import {reviewCandidate,candidateVersion,saveCandidateReview} from "../src/automation-review.js";
import {saveSourceChoice} from "../src/task-automation.js";
const memory=()=>{const data=new Map(); return {get:async k=>structuredClone(data.get(k)),put:async(k,v)=>data.set(k,structuredClone(v)),list:async()=>new Map()}};
const config={project:"p",revision:"cfg",mode:"production",options:[]};
const old={id:"b".repeat(64),kind:"drive",title:"提出",due:"2026-12-19",status:null,sourceUrl:"https://example.org",ready:true};
const current={...old,due:"2026-12-22"};
const record={itemId:"item",title:old.title,body:"registered",phase:"confirmed"};
test("自動反映は同じ作業の明確な延長だけ",()=>{
 assert.equal(duePolicy(current,old,{},false),true);
 for(const diff of [{stopSignal:true},{title:"新しい作業"},{ready:false},{due:"2026-12-16"},{sourceUrl:"other"},{registrationBlocked:true}]){
  assert.equal(duePolicy({...current,...diff},old,{},false),false);
 }
 assert.equal(duePolicy(current,old,null,false),false);
});
test("期限変更を再取得して照合し、本人編集・再実行時には書き込まない",async()=>{
 for(const changed of [true,false]){
 const storage=memory(), candidate={...current,originalCandidate:current,version:await candidateVersion(current)};
 const baseline={title:old.title,status:null,due:old.due,revision:"1"};
 await storage.put("automation:fields:p:"+old.id,{step:2,candidate:old,itemId:"item",baseline});
 let writes=0,due=old.due;
 const owner={id:ownerId},content={title:old.title,body:record.body};
 const api=async(q,v)=>{
  if(q.startsWith("mutation")){writes++;due=v.input.value.date;return {}}
  if(v.project)return {viewer:owner,node:{id:"p",owner,public:false,items:{nodes:[{id:"item",content}],totalCount:1,pageInfo:{hasNextPage:false}}}};
  return {viewer:owner,node:{id:"item",updatedAt:changed?"2":"1",project:{owner,id:"p",items:{totalCount:1}},content,fieldValues:{nodes:[{field:{id:"d"},date:due}],pageInfo:{hasNextPage:false}}}};
 };
 const run=()=>followDeadline(storage,{...config,due_field:"d",status_field:"s"},candidate,record,async(q,v)=>v.settingsProject?{viewer:owner,node:{id:"p",owner,fields:{nodes:[{id:"s",dataType:"SINGLE_SELECT",options:[]},{id:"d",dataType:"DATE"}],pageInfo:{hasNextPage:false}}}}:api(q,v),true);
 assert.equal(await run(),changed?"conflict":"due-updated");
 await run();assert.equal(writes,changed?0:1);
 assert.equal(due,changed?old.due:current.due);
 }
});
test("関連付けと保留を記憶し、版変更で再確認する",async()=>{
 for(const decision of ["link","hold"]){
 const s=memory(),row={...current,phase:"duplicate-review",duplicates:[{id:"match"}]};
 await s.put("automation:config",config);
 await s.put("automation:run",{configRevision:"cfg",candidates:[row]});
 await saveCandidateReview(s,{id:row.id,decision,linkedItem:"match",configRevision:"cfg",version:await candidateVersion(row)},[]);
 const saved=await s.get("automation:review:p:"+row.id);
 assert.equal((await reviewCandidate(row,saved,config)).ready,false);
 assert.equal((await reviewCandidate({...row,due:null},saved,config)).reviewChanged,true);
 }
});
test("判断の二重保存を拒否",async()=>{
 const s=memory(),row={...current,phase:"source-changed",itemId:"item"};
 await s.put("automation:config",{...config,enabled:true});
 await s.put("automation:run",{configRevision:"cfg",candidates:[row]});
 await s.put("automation:registration:p:"+row.id,record);
 const input={id:row.id,choice:"hold",version:await candidateVersion(row),configRevision:"cfg"};
 await saveSourceChoice(s,input);
 await assert.rejects(saveSourceChoice(s,input));
});


import {dailyPlan} from "../public/overview-summary.js";
test("今日の計画は期限と本人の指定を優先し、古い項目を除外。日本時間の翌日は含めない",()=>{
 const row={actionable:true,fieldsComplete:true,title:"予定",due:"2026-12-16"};
 const tasks=[...Array.from({length:7},()=>({...row})),{...row,plan:{focus:true},due:null},{...row,due:"2026-12-14"},{...row,stale:true},{...row,plan:{lane:"waiting"}}];
 const events=["14","15"].map(d=>({start:{date:"2026-12-"+d},end:{date:"2026-12-16"}}));
 const p=dailyPlan({tasks,calendar:{events}},Date.parse("2026-12-14T14:59:00Z"));
 assert.equal(p.urgent.length,1);assert.equal(p.events.length,1);
 assert.equal(p.picks.length,5);assert.ok(p.picks[0].plan.focus);
 assert.equal(p.later.length,3);assert.equal(p.waiting.length,1);
});


import {acknowledgeAlert,recordMonitorSignal,recordRecovery} from "../src/security-monitor.js";
import {notificationWarning} from "../src/health-summary.js";
test("既読は結果不明を再送せず、復旧通知は一度だけ作成",async()=>{
 const s=memory();await recordMonitorSignal(s,"cronStopped",100);
 const state=await s.get("security:monitor");state.alerts[0].status="unknown";
 await s.put("security:monitor",state);
 await assert.rejects(acknowledgeAlert(s,"bad",101));
 await acknowledgeAlert(s,state.alerts[0].id,102);
 assert.equal(notificationWarning(await s.get("security:monitor"),103),null);
 await recordRecovery(s,"cronStopped",104);await recordRecovery(s,"cronStopped",105);
 const updated=await s.get("security:monitor");
 assert.equal(updated.alerts[0].status,"unknown");
 assert.equal(updated.alerts[0].recoveredAt,104);
 assert.equal(updated.alerts.filter(a=>a.kind==="cronRecovered").length,1);
});


import {generationPlan,retainBackups,sealScheduledBackup} from "../src/scheduled-backup.js";
test("保持境界は7日・30日・90日。旧版、手動、保護済み世代を自動移動しない",()=>{
 const now=Date.UTC(2026,11,14,1),day=86400000;
 const rows=[0,7,8,8,30,30,40,40,90,90,100,100,100,100].map((age,i)=>({key:"f"+i,managed:true,bytes:99,trigger:i===12?"manual":"cron",protected:i===13,created:now-age*day+i}));
 const plan=generationPlan({objects:rows},{lastObject:{key:"f0"}},now);
 assert.ok(plan.rows.filter(r=>r.automatic).length>=4);
 assert.ok(plan.rows.filter(r=>r.created>=now-7*day).every(r=>r.keep));
 assert.equal(plan.rows.find(r=>r.url.endsWith("f12")).automatic,false);
 assert.equal(plan.rows.find(r=>r.url.endsWith("f13")).automatic,false);
});
test("無効時は通信なし。承認設定の模擬環境でも応答喪失後に再送しない",async()=>{
 const s=memory(),now=Date.UTC(2026,11,14),env={AUTOMATIC_BACKUP_ENABLED:"true",BACKUP_ENCRYPTION_KEY:crypto.getRandomValues(Buffer.alloc(32)).toString("base64")};
 const file=await sealScheduledBackup({version:4,documents:{}},env.BACKUP_ENCRYPTION_KEY);
 const digest=Buffer.from(await crypto.subtle.digest("SHA-256",Buffer.from(file))).toString("base64");
 await s.put("security:scheduledBackup",{lastSuccess:now,lastObject:{scope:"s",key:"latest",digest,trigger:"cron"}});
 let moved=0,opened=0;
 const destination=async()=>{opened++;return {scope:"s",get:async()=>({size:file.length,text:async()=>file}),
 list:async()=>({objects:["latest","old","keep"].map((key,i)=>({key,trigger:"cron",managed:true,bytes:file.length,created:i?now-9*86400000+i:now}))}),
 trash:async item=>{assert.equal(item.key,"old");moved++;throw Error("lost")}}};
 await retainBackups(env,s,now,destination);assert.equal(opened,0);
 env.BACKUP_RETENTION_MODE="trash-cron-v1";
 await assert.rejects(retainBackups(env,s,now,destination),/lost/);
 await retainBackups(env,s,now,destination);assert.equal(moved,1);
});


test("整理対象ゼロでも判定を記録し、同じ保存では再照合しない",async()=>{
  const storage=memory(),now=Date.UTC(2026,11,14);
  const env={AUTOMATIC_BACKUP_ENABLED:"true",BACKUP_RETENTION_MODE:"trash-cron-v1"};
  const snapshot={lastSuccess:now,lastObject:{scope:"s",key:"latest",trigger:"cron"}};
  await storage.put("security:scheduledBackup",snapshot);
  let calls=0;
  const destination=async()=>({scope:"s",list:async()=>{
    calls++;
    return {objects:[{key:"latest",managed:true,bytes:100,created:now,trigger:"cron"}]};
  }});
  await retainBackups(env,storage,now,destination);
  await retainBackups(env,storage,now+3600000,destination);
  assert.equal(calls,1);
  assert.deepEqual(await storage.get("security:backup-retention"),{
    checkedAt:now,snapshotAt:now,scanned:1,eligible:0,pending:false,movedAt:null
  });
});

test("通常保存の古い重複世代を1件だけ移動し6時間以内は移動しない",async()=>{
  const storage=memory(),now=Date.UTC(2026,11,14);
  const env={AUTOMATIC_BACKUP_ENABLED:"true",BACKUP_RETENTION_MODE:"trash-cron-v1",
    BACKUP_ENCRYPTION_KEY:crypto.getRandomValues(Buffer.alloc(32)).toString("base64")};
  const file=await sealScheduledBackup({version:4,documents:{}},env.BACKUP_ENCRYPTION_KEY);
  const digest=Buffer.from(await crypto.subtle.digest("SHA-256",Buffer.from(file))).toString("base64");
  const lastObject={scope:"s",key:"latest",digest,trigger:"cron"};
  await storage.put("security:scheduledBackup",{lastSuccess:now,lastObject});
  const moved=[];
  const destination=async()=>({scope:"s",get:async()=>({size:file.length,text:async()=>file}),
    list:async()=>({objects:["latest","old","second","keep"].map((key,i)=>({
      key,trigger:"cron",managed:true,bytes:file.length,created:i?now-9*86400000+i:now
    }))}),trash:async row=>moved.push(row.key)});
  await retainBackups(env,storage,now,destination);
  await storage.put("security:scheduledBackup",{lastSuccess:now+1,lastObject});
  await retainBackups(env,storage,now+1,destination);
  assert.deepEqual(moved,["old"]);
  const audit=await storage.get("security:backup-retention");
  assert.equal(audit.movedAt,now);
  assert.equal(audit.eligible,2);
  assert.equal(audit.pending,false);
});
