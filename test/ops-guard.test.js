import test from "node:test";
import assert from "node:assert/strict";
import { notificationWarning } from "../src/health-summary.js";
import { fallbackNeeded } from "../scripts/watchdog-fallback.mjs";
import { localStatus } from "../scripts/kit-local-status.mjs";

test("通知経路の失効と結果不明を見逃さず、受付済みは再送対象にしない",()=>{
  const m={gmailRequired:true,gmail:{available:true,connected:false},alerts:[]};
  assert.match(notificationWarning(m,0),/再接続/);
  m.gmail.connected=true;
  m.alerts.push({status:"accepted"},{status:"pending",createdAt:0});
  assert.equal(notificationWarning(m,7199999),null);
  assert.match(notificationWarning(m,7200000),/1件/);
  m.alerts.push({status:"unknown"});
  assert.match(notificationWarning(m,7200000),/2件/);
});
test("監視は90分以上経過時のみ補い、取得不能・実行中・直近の起動は重ねない",()=>{
  const run={status:"completed",createdAt:new Date(0).toISOString()};
  assert.equal(fallbackNeeded([run],5399999),false);
  assert.equal(fallbackNeeded([run],5400000),true);
  assert.equal(fallbackNeeded([run,{...run,status:"queued"}],5400000),false);
  assert.throws(()=>fallbackNeeded([],0));
  assert.throws(()=>fallbackNeeded([{createdAt:"invalid"}],0));
});
test("KITの保存履歴と期間外件数を分離し、開始日当日を期間外とみなさない",()=>{
  const item=date=>({lastSeen:"2026-12-10",row:{deadline:date+"T23:59:00+09:00"}});
  const result=localStatus({version:1,lastSuccess:"2026-12-11",coverage:{requested:{from:"2026-11-11"}},items:{a:item("2026-11-10"),b:item("2026-11-11")},history:[{ok:true,count:0}]});
  assert.equal(result.retainedOnly,2);
  assert.equal(result.beforeRange,1);
  assert.equal(result.lastReceived,0);
});


import {generationPlan} from "../src/scheduled-backup.js";
test("保存世代は直近、日別最新、照合済み、対象外を整理候補にしない",()=>{
 const now=Date.UTC(2026,11,12),state={lastObject:{key:"a"}};
 const list={objects:["a","b","c","d","e"].map((key,i)=>({key,created:i===4?now:now-9*86400000+i,managed:i!==3,bytes:99}))};
 const plan=generationPlan(list,state,now);
 assert.deepEqual(plan.rows.filter(r=>!r.keep).map(r=>r.url.split("=")[1]),["b"]);
 assert.equal(plan.other,1);
 assert.throws(()=>generationPlan({...list,truncated:true},state,now));
 assert.throws(()=>generationPlan(list,{...state,pending:{}},now));
 assert.throws(()=>generationPlan(list,{lastObject:{key:"missing"}},now));
});


import {possibleDuplicate} from "../src/task-registration.js";
import {driveTaskCandidates} from "../src/task-sources.js";
test("案件改名後の同じメールと表記揺れを止め、同一資料の別作業を許す",()=>{
 const mail={title:"ABC  提出",sourceUrl:"https://example.test/mail",kind:"mail"};
 const existing={title:"旧名",body:"根拠: "+mail.sourceUrl};
 assert.equal(possibleDuplicate(existing,mail),true);
 assert.equal(possibleDuplicate({title:"ａｂｃ 提出"},mail),true);
 assert.equal(possibleDuplicate(existing,{...mail,kind:"drive"}),false);
});
test("同日の資料で期限が異なる本人作業は確認待ち",async()=>{
 const inputs=["2026-12-16","2026-12-18"].map((due,i)=>({id:"s"+i,status:"read",facts:[{date:"2026-12-14",kind:"next",personal:true,taskKey:"draft",text:"案を作成",due}]}));
 const [task]=await driveTaskCandidates(inputs,Date.UTC(2026,11,14));
 assert.equal(task.ready,false);
 assert.match(task.reason,/期限/);
});


import {assertBackupEnvelope} from "../public/backup-format.js";
test("手動復元は自動保存と復旧鍵を区別して送信前に停止",()=>{
 assert.throws(()=>assertBackupEnvelope({format:"personal-dashboard-scheduled-backup"}),/自動保存/);
 assert.throws(()=>assertBackupEnvelope({format:"personal-dashboard-recovery-key"}),/復旧鍵/);
});
