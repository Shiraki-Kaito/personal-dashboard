import {ownerId, RemoteError} from './github.js';
import {InputError} from './sync.js';
import {registrationInventory} from './task-registration.js';

const issueQuery = `query($number:Int!) {
 viewer { id }
 repository(owner:"Shiraki-Kaito",name:"life") {
  nameWithOwner isPrivate owner { id }
  issue(number:$number) { id number title url state updatedAt }
 }
}`;
const linkMutation = `mutation($input:AddProjectV2ItemByIdInput!) {
 addProjectV2ItemById(input:$input) { item { id } }
}`;

// 専用OAuthの要求関数を受け取り、対象は本人の非公開lifeに固定する。
export async function previewLifeIssue(project, number, request) {
 if(!Number.isSafeInteger(number)||number<1)throw new InputError('Issue番号が不正です');
 const data=await request(issueQuery,{number},true);
 const repository=data.repository;
 if(data.viewer?.id!==ownerId||repository?.owner?.id!==ownerId||repository.nameWithOwner!=='Shiraki-Kaito/life'||repository.isPrivate!==true)
  throw new RemoteError('本人所有の非公開lifeを確認できません');
 const issue=repository.issue;
 if(!issue?.id||issue.number!==number||issue.url!==`https://github.com/Shiraki-Kaito/life/issues/${number}`||!issue.updatedAt)
  throw new RemoteError('lifeのIssueを確認できません');
 const matches=(await registrationInventory(project,request)).filter(item=>item.content?.id===issue.id);
 if(matches.length>1)throw new RemoteError('同じIssueの関連付けが複数あります');
 return {project,issue:{id:issue.id,number,title:issue.title,url:issue.url,state:issue.state,updatedAt:issue.updatedAt},itemId:matches[0]?.id||null,archived:matches[0]?.isArchived||false};
}

// DOの直列処理内で使用。結果不明の追加は再送せず、GitHubの全ページを再照合する。
export async function linkLifeIssue(storage, preview, request) {
 const current=await previewLifeIssue(preview.project,preview.issue?.number,request);
 if(current.issue.id!==preview.issue.id||current.issue.updatedAt!==preview.issue.updatedAt)
  throw new InputError('Issueが変更されました。内容を再確認してください');
 const key=`life:link:${current.project}:${current.issue.id}`;
 const previous=await storage.get(key);
 if(current.itemId){
  const result={...current,phase:current.archived?'archived':'confirmed'};
  await storage.put(key,result);return result;
 }
 if(previous) return {...current,phase:'unknown'};
 if(current.issue.state!=='OPEN')throw new InputError('終了済みIssueは新しく登録しません');
 const pending={...current,phase:'unknown'};
 await storage.put(key,pending);
 try {
  await request(linkMutation,{input:{projectId:current.project,contentId:current.issue.id}},false);
 }catch{
  // 応答だけ失われた場合も照合へ進む。追加の無条件再送はしない。
 }
 let result;
 try{
  const verified=await previewLifeIssue(current.project,current.issue.number,request);
  result={...verified,phase:verified.itemId?(verified.archived?'archived':'confirmed'):'unknown'};
 }catch{return pending;}
 await storage.put(key,result);return result;
}
