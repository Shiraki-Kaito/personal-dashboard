import {registrationInventory} from "./task-registration.js";
import { github } from "./github.js";
import {lifeTaskApi} from './life-task-sync.js';
import { same, synchronize } from "./sync.js";

// 初回登録の状態・期限を段階別に確定し、再起動後も以前の基準値から照合する。
// 完了後はGitHub側で変更された値へ再適用しない。
export async function initializeReviewedFields(
  storage,
  config,
  candidate,
  itemId,
  request,
) {
  const key = "automation:fields:" + config.project + ":" + candidate.id;
  const saved = (await storage.get(key)) || {
    step: 0,
    candidate,
    itemId,
    project: config.project,
    pendingId: null,
  };
  if (saved.step === 2) return { complete: true };
  await storage.put(key, saved);
  const syncKey = "task:" + config.project + ":" + itemId;
  let capture = false;
  const api = (await storage.get('life:config'))?.issuePrimary ? lifeTaskApi({...config,item:itemId},request,storage) : github({ ...config, item: itemId }, request);
  const adapter = {
    get: async () => storage.get(syncKey),
    put: async (_, value) => {
      if (capture && value.pending) saved.pendingId = value.pending.id;
      await storage.put(syncKey, value);
      await storage.put(key, saved);
    },
  };
  for (; saved.step < 2;) {
    const previous = await storage.get(syncKey);
    if (previous?.pending && previous.pending.id !== saved.pendingId)
      return {
        complete: false,
        reason: "タスク画面の別の未同期操作があります",
      };
    const field = saved.step === 0 ? "status" : "due";
    const value = candidate[field];
    let state = await synchronize("refresh", {}, config, api, adapter);
    if (state.error) return { complete: false, reason: state.phase };
    if (state.pending) {
      state = await synchronize(
        "retry",
        { id: state.pending.id },
        config,
        api,
        adapter,
      );
    } else if (state.remote[field] !== value) {
      capture = true;
      state = await synchronize(
        "edit",
        { field, value, base: state.remote },
        config,
        api,
        adapter,
      );
      capture = false;
    }
    if (state.error || state.pending || state.remote[field] !== value)
      return { complete: false, reason: state.phase };
    saved.step++;
    if (saved.step === 2) saved.baseline = state.remote;
    await storage.put(key, saved);
  }
  return { complete: true };
}

// 新しく登録した時点の版を基準とする。旧台帳に版がなければ本人の承認を待つ。
export function duePolicy(candidate,previous,baseline,approved){
  if(candidate.stopSignal || !candidate.ready || candidate.registrationBlocked || candidate.reviewChanged ||
      !candidate.due || candidate.due===previous.due || previous.title!==candidate.title ||
      candidate.kind!==previous.kind || candidate.humanConfirmed ||
      !["mail","drive","kit"].includes(candidate.kind)) return false;
  if(approved) return true;
  return !!baseline && !!previous.due && candidate.due>previous.due &&
    candidate.sourceUrl===previous.sourceUrl && !previous.humanConfirmed &&
    !/取消|中止|不要|辞退|キャンセル|提出済|受付完了|変更前/.test(candidate.evidence||"");
}

export async function followDeadline(storage,config,candidate,record,request,allowRead){
  const prefix=config.project+":"+candidate.id;
  const key="automation:fields:"+prefix;
  const job=await storage.get(key);
  const previous=job?.candidate;
  const decision=await storage.get("automation:change:"+prefix);
  const choice=decision?.version===candidate.version && decision.itemId===record.itemId &&
    decision.configRevision===config.revision ? decision.choice : null;
  candidate.changeRevision=decision?.revision || null;
  candidate.previousDue=previous?.due ?? null;
  candidate.previousTitle=record.title;
  candidate.canApply=!!previous && job.step===2 && job.itemId===record.itemId && duePolicy(candidate,previous,null,true);
  if(choice==="keep" || choice==="hold")return choice==="keep"?"kept":"held";
  if(!previous || job.step!==2 || job.itemId!==record.itemId) return "source-changed";
  if(job.appliedVersion===candidate.version && !candidate.registrationBlocked)return "confirmed";

  if(!allowRead || !duePolicy(candidate,previous,job.baseline,choice==="apply"))return "source-changed";
  const syncKey="task:"+config.project+":"+record.itemId;
  const adapter={get:()=>storage.get(syncKey),put:(_,value)=>storage.put(syncKey,value)};
  if((await adapter.get())?.pending)return "fields-pending";
  candidate.followAttempt=true;
  const inventory=await registrationInventory(config.project,request);
  const target=inventory.find(item=>item.id===record.itemId);
  if(!target || target.isArchived || target.content?.title!==record.title ||
    target.content.body!==record.body || (record.issueUrl && target.content.url!==record.issueUrl)) return "conflict";
  const api=github({...config,item:record.itemId},request);
  const fresh=await synchronize("refresh",{},config,api,adapter);
  const remote=fresh.remote;
  if(!remote || fresh.error || fresh.pending || fresh.retryAt || !remote.revision ||
    remote.title!==record.title || remote.due!==previous.due ||
    remote.issue?.state==="CLOSED" || (job.baseline && !same(job.baseline,remote)) ||
    remote.status!==previous.status || remote.options?.some(o=>o.id===remote.status && ["Done","完了"].includes(o.name)) ||
    config.completed_options?.includes(remote.status))return "conflict";
  const result=await synchronize("edit",{field:"due",value:candidate.due,base:remote},config,api,adapter);
  if(result.pending || result.error || result.remote?.due!==candidate.due)return "fields-pending";
  job.baseline=result.remote;
  job.appliedVersion=candidate.version;
  job.candidate={...candidate.originalCandidate,status:remote.status};
  await storage.put(key,job);
  candidate.reason="元情報の期限変更をProjectに反映し、再取得で確認しました";
  return "due-updated";
}
