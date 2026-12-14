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
