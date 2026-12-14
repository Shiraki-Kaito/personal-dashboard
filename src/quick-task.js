import {InputError} from './sync.js';
import {projectSettings} from './github.js';
import {candidateDigest} from './task-registration.js';
import {registerTaskCandidate} from './life-migration.js';
import {initializeReviewedFields} from './automation-fields.js';
import {catalog} from './catalog.js';
import {taskBoard} from './task-board.js';
import {taskCategories} from './task-categories.js';

const maximumQuickTasks = 1000;
export function validateQuickTask(input) {
  if(!input || typeof input.id!=='string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(input.id))throw new InputError('入力を再取得してください');
  if(typeof input.title!=='string' || !input.title.trim() || input.title.trim().length>180 || /[\u0000-\u001f]/.test(input.title))throw new InputError('タスク名は1〜180文字で入力してください');
  if(!taskCategories.includes(input.group))throw new InputError('案件を選んでください');
  if(input.due!==null && (typeof input.due!=='string' || !/^20\d\d-\d\d-\d\d$/.test(input.due) || !Number.isFinite(Date.parse(input.due+'T00:00:00Z')) || new Date(input.due+'T00:00:00Z').toISOString().slice(0,10)!==input.due))throw new InputError('期限の日付が不正です');
  return {id:input.id,title:input.title.trim(),group:input.group,due:input.due};
}

// 同じ入力IDを再試行しても作成を重複させず、期限・分類まで保存してから完了にする。
export async function addQuickTask(storage, config, input, request) {
  const value=validateQuickTask(input), key='life:quick:'+value.id;
  const primary=await storage.get('life:config');
  if(!primary?.issuePrimary || primary.projectId!==config.project)throw new InputError('lifeをタスクの登録先に設定してください');
  let job=await storage.get(key);
  if(job && JSON.stringify(job.input)!==JSON.stringify(value))throw new InputError('送信済みの入力は変更できません。同じ内容で照合してください');
  if(job?.result?.phase==='confirmed')return job.result;
  if(!job){
    const jobs=await storage.list({prefix:'life:quick:',limit:maximumQuickTasks+1});
    const registrations=await storage.list({prefix:'automation:registration:',limit:maximumQuickTasks+1});
    if(jobs.size>=maximumQuickTasks || registrations.size>=maximumQuickTasks)throw new InputError('登録履歴の保存上限です。既存の記録を保持しています');
    const settings=await projectSettings(config,request);
    job={input:value,candidate:{id:await candidateDigest('manual:'+value.id),kind:'manual',title:value.title,group:value.group,due:value.due,status:settings.options?.find(option=>['Todo','未着手','未対応'].includes(option.name))?.id || null,humanConfirmed:true,evidence:'本人がタスク画面から入力',sourceUrl:'https://personal-dashboard.kait0.workers.dev/'}};
    await storage.put(key,job);
  }
  try{
    const registered=await registerTaskCandidate(storage,config,job.candidate,request);
    if(registered.phase==='duplicate-review'){
      job.result={phase:'duplicate-review',message:'同じ名前のタスクがあります。一覧で確認するか名前を変更してください。'};
      await storage.put(key,job);return job.result;
    }
    if(registered.phase!=='confirmed')return {phase:'pending',message:'登録結果を照合中です。入力を保持しています。同じ内容で再確認できます。'};
    const fields=await initializeReviewedFields(storage,config,job.candidate,registered.itemId,request);
    if(!fields.complete)return {phase:'pending',message:'Issueは登録済みです。期限・状態の照合が未完了です。同じ内容で再確認してください。'};
    const current=await catalog(config,request,storage,true);
    if(current.error) return {phase:'pending',message:'登録済みですが一覧取得に失敗しました。同じ内容で再確認してください。'};
    const board=await taskBoard(storage,config.project), existing=board.records.find(record=>record.id===registered.itemId);
    if(existing && existing.group!==value.group)throw new InputError('別の画面で案件が変更されました。上書きせず停止しました');
    if(!existing)await taskBoard(storage,config.project,{revision:board.revision,record:{id:registered.itemId,group:value.group,lane:'active',focus:true}});
    job.result={phase:'confirmed',itemId:registered.itemId,url:registered.issueUrl,message:'lifeに追加し、期限・案件の保存を確認しました。'};
    await storage.put(key,job);return job.result;
  }catch(error){return {phase:'pending',message:error instanceof InputError?error.message:'通信または照合に失敗しました。入力を保持しています。同じ内容で再確認してください。'};}
}
export async function pendingQuickTasks(storage) {
  const records=await storage.list({prefix:'life:quick:',limit:maximumQuickTasks+1});
  const pending=[...records.values()].filter(job=>!job.result?.phase || job.result.phase==='pending');
  return {count:pending.length,items:pending.slice(0,10).map(job=>job.input)};
}
