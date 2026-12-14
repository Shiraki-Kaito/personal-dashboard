import test from 'node:test';
import assert from 'node:assert/strict';
import {ownerId} from '../src/github.js';
import {previewMigration,migrateDraft,registerTaskCandidate} from '../src/life-migration.js';
import {lifeTaskApi} from '../src/life-task-sync.js';
import {synchronize} from '../src/sync.js';
import {reconcileLifeStates} from '../src/life-state-reconcile.js';
import {automationRestoreEntries} from '../src/automation-backup.js';

function fixture() {
 const values=new Map(),config={project:'p',item:'item',mode:'production',options:[{id:'todo',name:'Todo'},{id:'done',name:'Done'}],completed_options:['done']};
 const f={config,content:{__typename:'DraftIssue',id:'draft',title:'Fixture',body:'根拠の出典'},revision:'1',status:null,due:null,writes:0,lost:false,fail:false,items:true};
 f.storage={get:async key=>structuredClone(values.get(key)),put:async(key,value)=>values.set(key,structuredClone(value))};
 f.request=async(query,vars)=>{
  if(query.includes('repository(owner:'))return {viewer:{id:ownerId},repository:{id:'repo',nameWithOwner:'Shiraki-Kaito/life',isPrivate:true,owner:{id:ownerId}}};
  if(query.startsWith('mutation')) {
   f.writes++;if(f.fail)throw Error('network');
   if(query.includes('addProjectV2DraftIssue')){f.items=true;f.content={__typename:'DraftIssue',id:'draft',title:vars.input.title,body:vars.input.body};}
   else if(query.includes('convertProjectV2'))f.content={...f.content,__typename:'Issue',id:'issue',url:'https://github.com/Shiraki-Kaito/life/issues/1',state:'OPEN',updatedAt:'i1'};
   else if(query.includes('closeIssue')){f.content.state='CLOSED';f.content.updatedAt='i2';}
   else if(query.includes('reopenIssue')){f.content.state='OPEN';f.content.updatedAt='i3';}
   else {f.status=vars.input.value?.singleSelectOptionId ?? null;f.revision=String(+f.revision+1);}
   if(f.lost)throw Error('response lost');return {};
  }
  if(vars.item)return {viewer:{id:ownerId},node:{id:'item',updatedAt:f.revision,isArchived:false,content:structuredClone(f.content),project:{id:'p',owner:{id:ownerId},items:{totalCount:1}},fieldValues:{nodes:[{field:{id:undefined},optionId:f.status,date:f.due}],pageInfo:{hasNextPage:false}}}};
  return {viewer:{id:ownerId},node:{id:'p',public:false,owner:{id:ownerId},items:{totalCount:f.items?1:0,nodes:f.items?[{id:'item',isArchived:false,content:structuredClone(f.content)}]:[],pageInfo:{hasNextPage:false}}}};
 };
 return f;
}
test('変換は同じ項目・本文・期限を維持し、応答喪失と再実行でも再作成しない',async()=>{
 const f=fixture();f.lost=true;
 const preview=await previewMigration(f.storage,f.config,'item',f.request);
 const result=await migrateDraft(f.storage,f.config,preview,f.request);
 assert.equal(result.phase,'confirmed');assert.equal(result.itemId,'item');assert.equal(result.content.body,preview.content.body);
 assert.equal((await migrateDraft(f.storage,f.config,preview,f.request)).phase,'confirmed');assert.equal(f.writes,1);
});
test('変換失敗は再起動相当の再呼出しでも照合のみ、変更・未同期は拒否',async()=>{
 const f=fixture(),preview=await previewMigration(f.storage,f.config,'item',f.request);f.fail=true;
 assert.equal((await migrateDraft(f.storage,f.config,preview,f.request)).phase,'unknown');
 await migrateDraft(f.storage,f.config,preview,f.request);assert.equal(f.writes,1);
 f.content.body='external';await assert.rejects(migrateDraft(f.storage,f.config,preview,f.request),/変わりました/);
 await f.storage.put('task:p:item',{pending:{id:'pending'}});await assert.rejects(previewMigration(f.storage,f.config,'item',f.request),/未同期/);
});
test('新規自動タスクだけをlifeへ変換し、既存の登録は維持する',async()=>{
 const f=fixture();f.items=false;await f.storage.put('life:config',{issuePrimary:true,projectId:'p'});
 const candidate={id:'source',title:'Fixture',due:null,evidence:'Evidence',sourceUrl:'https://example.test'};
 const result=await registerTaskCandidate(f.storage,f.config,candidate,f.request);
 assert.equal(result.phase,'confirmed');assert.match(result.issueUrl,/life\/issues\/1/);
 await registerTaskCandidate(f.storage,f.config,candidate,f.request);assert.equal(f.writes,2);
 const g=fixture();await g.storage.put('life:config',{issuePrimary:true,projectId:'p'});await g.storage.put('automation:registration:p:source',{phase:'confirmed',itemId:'item'});
 await registerTaskCandidate(g.storage,g.config,candidate,g.request);assert.equal(g.writes,0);
});
test('完了と再開はIssueも照合し、失敗なら未同期を保持して再送しない',async()=>{
 const f=fixture();f.content={...f.content,__typename:'Issue',id:'issue',url:'https://github.com/Shiraki-Kaito/life/issues/1',state:'OPEN',updatedAt:'i1'};
 const api=lifeTaskApi(f.config,f.request,f.storage);
 let state=await synchronize('refresh',{},f.config,api,f.storage);
 state=await synchronize('edit',{field:'status',value:'done',base:state.remote},f.config,api,f.storage);
 assert.equal(state.pending,null);assert.equal(f.content.state,'CLOSED');
 state=await synchronize('edit',{field:'status',value:'todo',base:state.remote},f.config,api,f.storage);
 assert.equal(state.pending,null);assert.equal(f.content.state,'OPEN');
 const pending={id:'failure',field:'status',value:'done',base:state.remote};f.status='done';f.fail=true;
 const remote=await api.read();await assert.rejects(api.finish(pending,remote),/一致/);const writes=f.writes;
 await assert.rejects(api.finish(pending,remote),/再送/);assert.equal(f.writes,writes);
});
test('GitHub側の終了・再開とProject側の変更を照合し、初回不一致は上書きしない',async()=>{
 const f=fixture();f.status='todo';f.content={...f.content,__typename:'Issue',id:'issue',url:'https://github.com/Shiraki-Kaito/life/issues/1',state:'OPEN',updatedAt:'i1'};
 const inventory=()=>[{id:'item',content:structuredClone(f.content)}];
 await reconcileLifeStates(f.storage,f.config,inventory(),f.request);
 f.content.state='CLOSED';f.content.updatedAt='i2';
 assert.equal((await reconcileLifeStates(f.storage,f.config,inventory(),f.request)).attention,0);assert.equal(f.status,'done');
 f.content.state='OPEN';f.content.updatedAt='i3';
 await reconcileLifeStates(f.storage,f.config,inventory(),f.request);assert.equal(f.status,'todo');
 f.status='done';f.revision='3';await reconcileLifeStates(f.storage,f.config,inventory(),f.request);assert.equal(f.content.state,'CLOSED');
 const g=fixture();g.content={...f.content};g.status='todo';
 assert.equal((await reconcileLifeStates(g.storage,g.config,inventory(),g.request)).attention,1);assert.equal(g.writes,0);
});
test('Issueだけが並行変更された場合も同期の基準値を無効にする',async()=>{
 const f=fixture();f.content={...f.content,__typename:'Issue',id:'issue',url:'https://github.com/Shiraki-Kaito/life/issues/1',state:'OPEN',updatedAt:'i1'};
 const api=lifeTaskApi(f.config,f.request,f.storage);const state=await synchronize('refresh',{},f.config,api,f.storage);
 f.content.updatedAt='external';
 const result=await synchronize('edit',{field:'status',value:'done',base:state.remote},f.config,api,f.storage);
 assert.match(result.phase,/競合/);assert.equal(f.writes,0);
});
test('復元はlifeの保存先を維持するが、登録済み判定・認可・自動有効化は戻さない',()=>{
 const backup={config:null,records:[{destination:'life',project:'p',candidateId:'a'.repeat(64),operationId:crypto.randomUUID(),title:'Fixture',body:'source',createdAt:1}]};
 const restored=automationRestoreEntries(backup,{projects:[{project:'p'}]});
 const row=[...restored.values()][0];assert.equal(row.destination,'life');assert.equal(row.phase,'unknown');assert.equal(restored.size,1);
 backup.records[0].destination='other';assert.throws(()=>automationRestoreEntries(backup,{projects:[{project:'p'}]}),/形式/);
});
test('完了照合の直後にIssueが再開されても同期済みと表示しない',async()=>{
 const f=fixture();f.content={...f.content,__typename:'Issue',id:'issue',url:'https://github.com/Shiraki-Kaito/life/issues/1',state:'OPEN',updatedAt:'i1'};
 const api=lifeTaskApi(f.config,f.request,f.storage);const initial=await synchronize('refresh',{},f.config,api,f.storage);
 let reads=0;const concurrent={...api,read:async()=>{if(++reads===3){f.content.state='OPEN';f.content.updatedAt='external';}return api.read();}};
 const result=await synchronize('edit',{field:'status',value:'done',base:initial.remote},f.config,concurrent,f.storage);
 assert.ok(result.pending);assert.match(result.error,/照合中/);
});
test('本番同様に完了IDが省略された設定でも実フィールドのDoneで照合する',async()=>{
 const f=fixture();delete f.config.completed_options;
 f.content={...f.content,__typename:'Issue',id:'issue',url:'https://github.com/Shiraki-Kaito/life/issues/1',state:'OPEN',updatedAt:'i1'};
 const api=lifeTaskApi(f.config,f.request,f.storage);let state=await synchronize('refresh',{},f.config,api,f.storage);
 state=await synchronize('edit',{field:'status',value:'done',base:state.remote},f.config,api,f.storage);
 assert.equal(state.pending,null);assert.equal(f.content.state,'CLOSED');
 assert.equal((await reconcileLifeStates(f.storage,f.config,[{id:'item',content:f.content}],f.request)).attention,0);
});
test('状態照合は5件ずつ進み、最後の残り件数を0にして一巡する',async()=>{
 const f=fixture();f.content={...f.content,__typename:'Issue',id:'issue',url:'https://github.com/Shiraki-Kaito/life/issues/1',state:'OPEN',updatedAt:'i1'};
 const inventory=Array.from({length:6},(_,i)=>({id:'item'+i,content:{...f.content,url:`https://github.com/Shiraki-Kaito/life/issues/${i+1}`}}));
 const seen=new Set();const request=async(query,variables,...rest)=>{if(variables.item)seen.add(variables.item);return f.request(query,variables,...rest);};
 assert.deepEqual(await reconcileLifeStates(f.storage,f.config,inventory,request),{checked:5,attention:0,remaining:1});
 assert.deepEqual(await reconcileLifeStates(f.storage,f.config,inventory,request),{checked:1,attention:0,remaining:0});
 assert.equal(seen.size,6);
});
