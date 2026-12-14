import test from 'node:test';
import assert from 'node:assert/strict';
import {runLife,listLifeIssues,lifeProject} from '../src/life.js';
import {ownerId} from '../src/github.js';
const env={PROJECT_CONFIG:JSON.stringify({projects:[{project:'p',mode:'production',title:'タスク'}]})};
function fixture(){
 const values=new Map([['life:config',{enabled:true,projectId:'p'}]]),items=[];let writes=0;
 const storage={get:async k=>structuredClone(values.get(k)),put:async(k,v)=>values.set(k,structuredClone(v)),list:async({prefix})=>new Map([...values].filter(([key])=>key.startsWith(prefix)))};
 const issue=n=>({id:'issue'+n,number:n,title:'Fixture',url:`https://github.com/Shiraki-Kaito/life/issues/${n}`,state:'OPEN',updatedAt:'1'});
 const repo={nameWithOwner:'Shiraki-Kaito/life',owner:{id:ownerId},isPrivate:true};
 const request=async(query,variables)=>{
  if(query.includes('issues(first:100')){assert.ok(query.includes('labels:["task"]'));return {viewer:{id:ownerId},repository:{...repo,issues:{totalCount:6,nodes:Array.from({length:6},(_,i)=>issue(i+1)),pageInfo:{hasNextPage:false}}}};}
  if(query.includes('issue(number:'))return {viewer:{id:ownerId},repository:{...repo,issue:issue(variables.number)}};
  if(query.startsWith('mutation')){writes++;items.push({id:'item'+writes,isArchived:false,content:{id:variables.input.contentId}});return {};}
  return {viewer:{id:ownerId},node:{id:'p',public:false,owner:{id:ownerId},items:{totalCount:items.length,nodes:items,pageInfo:{hasNextPage:false}}}};
 };
 return {storage,request,get writes(){return writes;}};
}
test('毎時処理はtaskラベル付き未完了Issueを5件ずつ照合し、再実行でも重複しない',async()=>{
 const f=fixture();let result=await runLife(env,f.storage,{request:f.request});assert.equal(result.run.added,5);assert.equal(result.run.remaining,1);
 result=await runLife(env,f.storage,{request:f.request});assert.equal(result.run.added,1);assert.equal(result.run.linked,6);
 await runLife(env,f.storage,{request:f.request});assert.equal(f.writes,6);
 await f.storage.put('life:config',{enabled:false,projectId:'p'});await runLife(env,f.storage,{request:()=>{throw Error('must not run');}});
});
test('ページ欠落と不明Projectを拒否し、失敗時は前回成功情報を維持する',async()=>{
 const f=fixture();await runLife(env,f.storage,{request:f.request});
 const previous=(await f.storage.get('life:run')).lastSuccess;
 const result=await runLife(env,f.storage,{request:()=>{throw Error('network');}});assert.equal(result.run.lastSuccess,previous);assert.ok(result.run.error);
 await assert.rejects(listLifeIssues(async()=>({viewer:{id:ownerId},repository:{nameWithOwner:'Shiraki-Kaito/life',isPrivate:true,owner:{id:ownerId},issues:{totalCount:1,nodes:[],pageInfo:{hasNextPage:false}}}})),/件数/);
 assert.throws(()=>lifeProject(env,'other'),/実運用/);
});
