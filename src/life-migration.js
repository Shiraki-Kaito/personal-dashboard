import {ownerId, RemoteError, github} from './github.js';
import {InputError} from './sync.js';
import {registrationInventory, registerCandidate} from './task-registration.js';

const repositoryQuery = `query { viewer{id} repository(owner:"Shiraki-Kaito",name:"life"){id nameWithOwner isPrivate owner{id}} }`;
const convertMutation = `mutation($input:ConvertProjectV2DraftIssueItemToIssueInput!){convertProjectV2DraftIssueItemToIssue(input:$input){item{id}}}`;

export async function lifeRepository(request) {
  const data = await request(repositoryQuery, {}, true), repo = data.repository;
  if (data.viewer?.id !== ownerId || !repo?.id || repo.owner?.id !== ownerId || repo.nameWithOwner !== 'Shiraki-Kaito/life' || repo.isPrivate !== true)
    throw new RemoteError('本人所有の非公開lifeを確認できません');
  return repo.id;
}
const isLifeIssue = content => content?.__typename === 'Issue' && /^https:\/\/github\.com\/Shiraki-Kaito\/life\/issues\/[1-9]\d*$/.test(content.url || '');

// 一覧だけで変換しない。本文・状態・期限・未同期操作を含めて確認用の版を保存する。
export async function previewMigration(storage, config, itemId, request) {
  const repositoryId = await lifeRepository(request);
  const item = (await registrationInventory(config.project, request)).find(row => row.id === itemId);
  if (!item || item.isArchived || !['DraftIssue','Issue'].includes(item.content?.__typename)) throw new InputError('移行できるタスクを選択してください');
  if (item.content.__typename === 'Issue' && !isLifeIssue(item.content)) throw new InputError('life以外のIssueは移行しません');
  if ((await storage.get(`task:${config.project}:${itemId}`))?.pending) throw new InputError('未同期操作を解決してから移行してください');
  const fields = await github({...config,item:itemId}, request).read();
  return {project:config.project,itemId,repositoryId,content:item.content,fields};
}

function unchanged(before, after) {
  return before.content.title === after.content.title && before.content.body === after.content.body &&
    before.fields.status === after.fields.status && before.fields.due === after.fields.due;
}

// 変換APIは同じProject項目を維持する。結果不明を再送せず、同じ項目の内容型で照合する。
export async function migrateDraft(storage, config, preview, request) {
  const current = await previewMigration(storage, config, preview.itemId, request);
  const key = `life:migration:${config.project}:${preview.itemId}`;
  const prior = await storage.get(key);
  if (current.project !== preview.project || current.repositoryId !== preview.repositoryId) throw new InputError('移行先が変わりました');
  if (!unchanged(preview,current)) throw new InputError('本文・状態・期限が変わりました。プレビューを再取得してください');
  if (isLifeIssue(current.content)) {
    const result = {...current,phase:'confirmed'}; await storage.put(key,result); return result;
  }
  if (prior) return {...current,phase:'unknown'};
  if (current.fields.revision !== preview.fields.revision || current.content.id !== preview.content.id) throw new InputError('タスクが変更されました');
  await storage.put(key,{...current,phase:'unknown'});
  try { await request(convertMutation,{input:{itemId:current.itemId,repositoryId:current.repositoryId}},false); } catch { /* 読み戻しのみ。再送しない。 */ }
  let verified;
  try { verified = await previewMigration(storage,config,preview.itemId,request); } catch { return {...current,phase:'unknown'}; }
  const phase = isLifeIssue(verified.content) ? (unchanged(current,verified) ? 'confirmed' : 'conflict') : 'unknown';
  const result = {...verified,phase}; await storage.put(key,result); return result;
}

// 新規のみをlifeへ。既存Draftは本人がプレビューしてから別経路で移行する。
export async function registerTaskCandidate(storage, config, candidate, request, now = Date.now()) {
  const primary = await storage.get('life:config');
  const key = `automation:registration:${config.project}:${candidate.id}`;
  const previous = await storage.get(key);
  const destination = previous?.destination || (!previous && primary?.issuePrimary && primary.projectId === config.project ? 'life' : 'project');
  if (destination === 'life') await lifeRepository(request);
  let record = await registerCandidate(storage,config.project,candidate,request,now,{destination});
  if (destination !== 'life' || record.phase !== 'confirmed') return record;
  if(record.issueUrl)return record; // 変換済み。後続の未同期フィールドを移行チェックで妨げない。
  await storage.put(key,{...record,destination:'life',phase:'conversion-pending'});
  const preview = await previewMigration(storage,config,record.itemId,request);
  const converted = await migrateDraft(storage,config,preview,request);
  record = {...record,destination:'life',phase:converted.phase === 'confirmed' ? 'confirmed' : 'conversion-pending',issueUrl:converted.content?.url || null};
  await storage.put(key,record);
  return record;
}
