import test from 'node:test';
import assert from 'node:assert/strict';
import {ownerId} from '../src/github.js';
import {previewLifeIssue,linkLifeIssue} from '../src/life-links.js';
function fixture(){
 const values=new Map();const items=[];let writes=0,lost=false,failed=false;
 const request=async(query,variables)=>{
  if(query.includes('repository(owner:'))return {viewer:{id:ownerId},repository:{nameWithOwner:'Shiraki-Kaito/life',owner:{id:ownerId},isPrivate:true,issue:{id:'issue',number:1,title:'Fixture',url:'https://github.com/Shiraki-Kaito/life/issues/1',state:'OPEN',updatedAt:'1'}}};
  if(query.startsWith('mutation')){writes++;if(failed)throw Error('failure');items.push({id:'item',isArchived:false,content:{id:'issue'}});if(lost)throw Error('lost');return {};}
  return {viewer:{id:ownerId},node:{id:variables.project,owner:{id:ownerId},public:false,items:{totalCount:items.length,nodes:items,pageInfo:{hasNextPage:false}}}};
 };
 return {request,storage:{get:async key=>values.get(key),put:async(key,value)=>values.set(key,value)},get writes(){return writes;},lose:()=>lost=true,fail:()=>failed=true,items};
}
test('lifeはプレビュー後に1回だけ関連付け、再取得で確認する',async()=>{
 const f=fixture();const preview=await previewLifeIssue('p',1,f.request);
 assert.equal(preview.itemId,null);assert.equal(f.writes,0);
 assert.equal((await linkLifeIssue(f.storage,preview,f.request)).phase,'confirmed');
 assert.equal((await linkLifeIssue(f.storage,preview,f.request)).phase,'confirmed');assert.equal(f.writes,1);
});
test('応答喪失は照合し、結果不明の追加は再送しない',async()=>{
 for(const mode of ['lose','fail']){
  const f=fixture();f[mode]();const preview=await previewLifeIssue('p',1,f.request);
  assert.equal((await linkLifeIssue(f.storage,preview,f.request)).phase,mode==='lose'?'confirmed':'unknown');
  await linkLifeIssue(f.storage,preview,f.request);assert.equal(f.writes,1);
 }
});
test('本人以外・不正な番号・変更済みIssueを追加しない',async()=>{
 const f=fixture();await assert.rejects(previewLifeIssue('p',0,f.request),/番号/);
 await assert.rejects(previewLifeIssue('p',1,async()=>({viewer:{id:'other'}})),/本人/);
 const preview=await previewLifeIssue('p',1,f.request);preview.issue.updatedAt='old';
 await assert.rejects(linkLifeIssue(f.storage,preview,f.request),/変更/);assert.equal(f.writes,0);
});
