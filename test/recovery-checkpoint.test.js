import test from 'node:test';
import assert from 'node:assert/strict';
import {captureRecoveryCheckpoint,recoveryCheckpointView,recoveryTargetMs} from '../src/recovery-checkpoint.js';
function storage(){
  let value, reads=0, failed=false;
  return {get:async()=>structuredClone(value),put:async(k,v)=>{value=structuredClone(v);},getCurrentBookmark:async()=>{reads++;if(failed)throw Error('private-provider-error');return 'synthetic-bookmark';},fail:()=>{failed=true;},reads:()=>reads};
}
test('復旧地点は毎時確認し、12時間境界と時計逆行を要確認として扱う',async()=>{
 const s=storage(),now=1_000_000;
 assert.equal((await recoveryCheckpointView(s,now)).stale,true);
 await captureRecoveryCheckpoint(s,now);
 await captureRecoveryCheckpoint(s,now+1);
 assert.equal(s.reads(),1);
 assert.equal((await recoveryCheckpointView(s,now+recoveryTargetMs-1)).stale,false);
 assert.equal((await recoveryCheckpointView(s,now+recoveryTargetMs)).stale,true);
 assert.equal((await recoveryCheckpointView(s,now-1)).stale,true);
 assert.equal(JSON.stringify(await recoveryCheckpointView(s,now)).includes('synthetic-bookmark'),false);
});
test('取得失敗は最終成功と復旧地点を保持し、秘密のエラー原文を返さない',async()=>{
 const s=storage(),now=1_000_000;
 await captureRecoveryCheckpoint(s,now);s.fail();
 await captureRecoveryCheckpoint(s,now+3_600_000);
 const view=await recoveryCheckpointView(s,now+3_600_000);
 assert.equal(view.lastSuccess,now);assert.equal(view.lastAttempt,now+3_600_000);
 assert.ok(view.error);assert.equal(JSON.stringify(view).includes('private-provider-error'),false);
 assert.equal((await s.get()).bookmark,'synthetic-bookmark');
});
test('PITR非対応環境を確認成功と扱わない',async()=>{
 const s=storage(); delete s.getCurrentBookmark;
 await captureRecoveryCheckpoint(s,1_000_000);
 const view=await recoveryCheckpointView(s,1_000_000);
 assert.equal(view.lastSuccess,null);assert.equal(view.stale,true);assert.ok(view.error);
});
