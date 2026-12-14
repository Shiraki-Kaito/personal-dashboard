import test from 'node:test';
import assert from 'node:assert/strict';
import { backupCoverage } from '../src/backup-coverage.js';

test('対象外件数だけを返し本文・URLを返さず、対象以外の保存領域を読まない', async () => {
  const result = await backupCoverage({
    list:async options=>{assert.deepEqual(options,{prefix:'notes:draft:',limit:21});return new Map([['id',{text:'private-body',url:'private-url'}]]);},
    get:async key=>{assert.equal(key,'drive:progress:index');return {records:[{title:'private-title'},{}]};},
  });
  assert.deepEqual(result,{noteDrafts:{count:1,limited:false},progressReports:{count:2,limited:false}});
  assert.equal(JSON.stringify(result).includes('private'), false);
});
test('空の保存先と読取失敗・不正な索引を区別する', async () => {
  const empty = await backupCoverage({list:async()=>new Map(),get:async()=>undefined});
  assert.equal(empty.noteDrafts.count,0);assert.equal(empty.progressReports.count,0);
  const failed = await backupCoverage({list:async()=>{throw Error('secret');},get:async()=>({records:'invalid'})});
  assert.equal(failed.noteDrafts.count,null);assert.equal(failed.progressReports.count,null);
});
test('下書き一覧が上限なら全件扱いせず、片方の障害でも他方を診断する', async () => {
  const result = await backupCoverage({list:async()=>new Map(Array.from({length:21},(_,i)=>[i,{}])),get:async()=>{throw Error('offline');}});
  assert.deepEqual(result.noteDrafts,{count:21,limited:true});
  assert.equal(result.progressReports.count,null);
});
