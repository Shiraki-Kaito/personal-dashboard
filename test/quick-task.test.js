import test from 'node:test';
import assert from 'node:assert/strict';
import {addQuickTask,validateQuickTask,pendingQuickTasks} from '../src/quick-task.js';
import {ownerId} from '../src/github.js';
function fixture(){
 const values=new Map([['life:config',{issuePrimary:true,projectId:'p'}]]),items=[];
 const config={project:'p',mode:'production',title:'タスク',status_field:'s',due_field:'d'};
 const options=[{id:'todo',name:'Todo'},{id:'done',name:'Done'}];
 const f={writes:0,requests:0,fail:false,lost:false};
 const storage={get:async key=>structuredClone(values.get(key)),put:async(key,value)=>values.set(key,structuredClone(value)),list:async({prefix})=>new Map([...values].filter(([key])=>key.startsWith(prefix)))};
 storage.transaction=async fn=>fn(storage);f.storage=storage;f.config=config;
 const fields=item=>({nodes:[{field:{id:'s'},optionId:item.status},{field:{id:'d'},date:item.due}],pageInfo:{hasNextPage:false}});
 f.request=async(query,variables)=>{
  f.requests++;
  if(query.includes('repository(owner:'))return {viewer:{id:ownerId},repository:{id:'repo',isPrivate:true,owner:{id:ownerId},nameWithOwner:'Shiraki-Kaito/life'}};
  if(variables.settingsProject)return {viewer:{id:ownerId},node:{id:'p',owner:{id:ownerId},fields:{nodes:[{id:'s',dataType:'SINGLE_SELECT',options},{id:'d',dataType:'DATE'}],pageInfo:{hasNextPage:false}}}};
  if(query.startsWith('mutation')){
   f.writes++;if(f.fail)throw Error('offline');const input=variables.input;
   if(query.includes('addProjectV2DraftIssue'))items.push({id:'item',updatedAt:'1',isArchived:false,status:null,due:null,content:{__typename:'DraftIssue',id:'draft',title:input.title,body:input.body}});
   else if(query.includes('convertProjectV2'))items[0].content={...items[0].content,__typename:'Issue',id:'issue',url:'https://github.com/Shiraki-Kaito/life/issues/1',state:'OPEN',updatedAt:'i1'};
   else {const item=items[0];item[input.fieldId==='s'?'status':'due']=input.value?.singleSelectOptionId??input.value?.date??null;item.updatedAt=String(+item.updatedAt+1);}
   if(f.lost)throw Error('response lost');return {};
  }
  if(variables.item){const item=items[0];return {viewer:{id:ownerId},node:{...structuredClone(item),project:{id:'p',owner:{id:ownerId},items:{totalCount:items.length}},fieldValues:fields(item)}};}
  return {viewer:{id:ownerId},node:{id:'p',title:'タスク',url:'https://github.com/users/Shiraki-Kaito/projects/2',owner:{id:ownerId},public:false,items:{totalCount:items.length,nodes:items.map(item=>({...structuredClone(item),fieldValues:fields(item)})),pageInfo:{hasNextPage:false}}}};
 };return f;
}
const input=()=>({id:crypto.randomUUID(),title:'試験用の応募書類',group:'就活',due:'2027-01-07'});
test('簡易追加はlife・期限・案件を一度で保存し、同じ入力の再試行で作成を重複させない',async()=>{
 const f=fixture(),value=input();const result=await addQuickTask(f.storage,f.config,value,f.request);
 assert.equal(result.phase,'confirmed');assert.ok(f.requests<=40,`request budget ${f.requests}`);
 const board=await f.storage.get('task-board:p');assert.equal(board.records[0].group,'就活');assert.equal(board.records[0].focus,true);
 assert.equal((await f.storage.get('task:p:item')).remote.due,value.due);
 const writes=f.writes;assert.equal((await addQuickTask(f.storage,f.config,value,f.request)).phase,'confirmed');assert.equal(f.writes,writes);
 assert.equal((await pendingQuickTasks(f.storage)).count,0);
 await assert.rejects(addQuickTask(f.storage,f.config,{...value,title:'変更'},f.request),/送信済み/);
});
test('応答喪失を照合し、結果不明の入力は再起動後も復元して再送を止める',async()=>{
 const f=fixture(),value=input();f.fail=true;
 assert.equal((await addQuickTask(f.storage,f.config,value,f.request)).phase,'pending');const writes=f.writes;
 assert.deepEqual((await pendingQuickTasks(f.storage)).items,[value]);f.fail=false;
 assert.equal((await addQuickTask(f.storage,f.config,value,f.request)).phase,'pending');assert.equal(f.writes,writes);
 const g=fixture();g.lost=true;const first=await addQuickTask(g.storage,g.config,input(),g.request);assert.equal(first.phase,'pending');
 const saved=(await pendingQuickTasks(g.storage)).items[0];g.lost=false;
 const recovered=await addQuickTask(g.storage,g.config,saved,g.request);assert.equal(recovered.phase,'confirmed',recovered.message);
});
test('不正な日付・案件・過大タイトルを拒否し、未接続の保存先へ作成しない',async()=>{
 const value=input();for(const change of [{due:'2027-02-29'},{group:'勝手な分類'},{title:'a'.repeat(181)},{id:'invalid'}])assert.throws(()=>validateQuickTask({...value,...change}));
 const f=fixture();await f.storage.put('life:config',{issuePrimary:false,projectId:'p'});
 await assert.rejects(addQuickTask(f.storage,f.config,value,f.request),/登録先/);assert.equal(f.writes,0);
});
