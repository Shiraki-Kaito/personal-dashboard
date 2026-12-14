import {ownerId, RemoteError, transport} from './github.js';
import {projectsFrom} from './catalog.js';
import {InputError} from './sync.js';
import {lifeConnectionView,lifeToken} from './life-auth.js';
import {previewLifeIssue,linkLifeIssue} from './life-links.js';
import {registrationInventory} from './task-registration.js';
import {lifeRepository,previewMigration,migrateDraft} from './life-migration.js';
import {lifeTaskApi} from './life-task-sync.js';
import {reconcileLifeStates} from './life-state-reconcile.js';
import {addQuickTask,pendingQuickTasks} from './quick-task.js';
const maximumPages=10;
const maximumLinksPerRun=5;
const listQuery=`query($cursor:String){ viewer{id} repository(owner:"Shiraki-Kaito",name:"life"){
 nameWithOwner isPrivate owner{id} issues(first:100,after:$cursor,states:OPEN,labels:["task"],orderBy:{field:CREATED_AT,direction:ASC}){
 totalCount pageInfo{hasNextPage endCursor} nodes{id number title url updatedAt}
 }}}`;
export function lifeProject(env,id){
 const project=projectsFrom(env.PROJECT_CONFIG).find(p=>p.project===id&&p.mode==='production'&&p.title==='タスク');
 if(!project)throw new InputError('登録先は設定済みの実運用Projectを選択してください');
 return project;
}
export async function listLifeIssues(request){
 const issues=[],ids=new Set(),cursors=new Set();let cursor=null,total;
 for(let page=0;page<maximumPages;page++){
  const data=await request(listQuery,{cursor},true),repo=data.repository;
  if(data.viewer?.id!==ownerId||repo?.owner?.id!==ownerId||repo.nameWithOwner!=='Shiraki-Kaito/life'||repo.isPrivate!==true)throw new RemoteError('本人所有の非公開lifeを確認できません');
  const connection=repo.issues;
  if(!Array.isArray(connection?.nodes)||!Number.isSafeInteger(connection.totalCount))throw new RemoteError('Issue一覧が不完全です');
  total??=connection.totalCount;
  if(total!==connection.totalCount)throw new RemoteError('取得中にIssue件数が変わりました');
  for(const issue of connection.nodes){
   if(!issue?.id||ids.has(issue.id)||!Number.isSafeInteger(issue.number)||issue.url!==`https://github.com/Shiraki-Kaito/life/issues/${issue.number}`)throw new RemoteError('Issue一覧が不整合です');
   ids.add(issue.id);issues.push(issue);
  }
  if(connection.pageInfo?.hasNextPage===false){if(issues.length!==total)throw new RemoteError('Issue件数が一致しません');return issues;}
  cursor=connection.pageInfo?.endCursor;if(!cursor||cursors.has(cursor))throw new RemoteError('Issueの続きが取得できません');cursors.add(cursor);
 }
 throw new RemoteError('Issue取得上限です。全件確認できないため追加を停止しました');
}
export async function lifeView(env,storage){
 return {connection:await lifeConnectionView(env,storage),config:await storage.get('life:config')||{enabled:false,projectId:null},run:await storage.get('life:run')||null,quickPending:await pendingQuickTasks(storage),projects:projectsFrom(env.PROJECT_CONFIG).filter(p=>p.mode==='production'&&p.title==='タスク').map(p=>({id:p.project,title:p.title||'タスク'}))};
}
export async function configureLife(env,storage,input){
 if(typeof input.enabled!=='boolean')throw new InputError('自動連携の指定が不正です');
 const project=lifeProject(env,input.projectId);
 if(input.enabled&&(await lifeConnectionView(env,storage)).state!=='connected')throw new InputError('life専用OAuthを先に認可してください');
 const previous=await storage.get('life:config');
 if(previous?.issuePrimary && previous.projectId!==project.project)throw new InputError('life移行後のProject変更はできません');
 await storage.put('life:config',{...previous,projectId:project.project,enabled:input.enabled});
 return lifeView(env,storage);
}
// 全件取得が完了してから既存項目を照合。既存の自動登録DraftIssueは変換しない。
export async function runLife(env,storage,{send=fetch,now=Date.now(),request:provided}={}){
 const config=await storage.get('life:config');if(!config?.enabled)return lifeView(env,storage);
 const old=await storage.get('life:run');
 const run={...old,lastAttempt:now,error:null};await storage.put('life:run',run);
 try{
  const project=lifeProject(env,config.projectId);
  const request=provided||transport(await lifeToken(env,storage,send,now),send);
  const issues=await listLifeIssues(request),inventory=await registrationInventory(config.projectId,request);
  const linked=new Set(inventory.map(item=>item.content?.id).filter(Boolean));
  let added=0,unknown=0,remaining=0,processed=0;
  for(const issue of issues){
   if(linked.has(issue.id))continue;
   // 未確認の書込みを繰り返さず、他の確実な新規Issueの処理を妨げない。
   if(await storage.get(`life:link:${config.projectId}:${issue.id}`)){unknown++;continue;}
   if(processed>=maximumLinksPerRun){remaining++;continue;}
   const preview=await previewLifeIssue(config.projectId,issue.number,request);
   if(preview.issue.updatedAt!==issue.updatedAt){remaining++;continue;}
   const result=await linkLifeIssue(storage,preview,request);processed++;
   if(result.phase==='confirmed'){added++;linked.add(issue.id);}else unknown++;
  }
  Object.assign(run,{lastSuccess:now,total:issues.length,linked:issues.filter(issue=>linked.has(issue.id)).length,added,unknown,remaining});
  if(config.issuePrimary)run.states=await reconcileLifeStates(storage,project,inventory,request);
 }catch(error){run.error=error instanceof InputError||error instanceof RemoteError?error.message:'life連携に失敗しました。保存済み結果を保持しています';}
 await storage.put('life:run',run);return lifeView(env,storage);
}
export async function lifeOperation(env,storage,input,send=fetch){
 if(input.action==='configure')return configureLife(env,storage,input);
 if(input.action==='run')return runLife(env,storage,{send});
 const config=await storage.get('life:config');lifeProject(env,config?.projectId);
 const request=transport(await lifeToken(env,storage,send),send);
 const project=lifeProject(env,config.projectId);
 if(input.action==='quick-add')return addQuickTask(storage,project,input,request);
 if(input.action==='primary'){
  await lifeRepository(request);
  const automation=await storage.get('automation:config');
  if(automation?.project && automation.project!==config.projectId)throw new InputError('自動登録先Projectと一致させてください');
  await storage.put('life:config',{...config,issuePrimary:true});return lifeView(env,storage);
 }
 if(input.action==='migration-list'){
  return {items:(await registrationInventory(config.projectId,request)).filter(item=>!item.isArchived&&item.content?.__typename==='DraftIssue').map(item=>({id:item.id,title:item.content.title}))};
 }
 if(input.action==='migration-preview'){
  const preview=await previewMigration(storage,project,input.itemId,request);
  const ticket=crypto.randomUUID();await storage.put('life:migration-preview',{ticket,preview,expires:Date.now()+600000});return {ticket,...preview};
 }
 if(input.action==='migrate'){
  const saved=await storage.get('life:migration-preview');
  if(!config.issuePrimary||!saved||saved.ticket!==input.ticket||saved.expires<Date.now()||saved.preview.project!==config.projectId)throw new InputError('移行プレビューを再取得してください');
  const result=await migrateDraft(storage,project,saved.preview,request);
  if(result.phase==='confirmed'){
   await lifeTaskApi({...project,item:result.itemId},request,storage).finish({id:'migration:'+result.itemId,field:'status',value:result.fields.status,base:result.fields},result.fields);
  }
  return result;
 }
 if(input.action==='preview'){
  const preview=await previewLifeIssue(config.projectId,input.number,request);
  const ticket=crypto.randomUUID();await storage.put('life:preview',{ticket,preview,expires:Date.now()+600000});return {ticket,...preview};
 }
 if(input.action==='link'){
  const saved=await storage.get('life:preview');
  if(!saved||saved.ticket!==input.ticket||saved.expires<Date.now()||saved.preview.project!==config.projectId)throw new InputError('プレビューを再取得してください');
  // 再実行も同じIssue IDを照合し、結果不明なら追加しない。
  return linkLifeIssue(storage,saved.preview,request);
 }
 throw new InputError('lifeの操作が不正です');
}
