import {alertSubject,lookupReceipts} from "./notification-receipts.js";
import {InputError} from "./sync.js";
import { scheduledBackupView } from './scheduled-backup.js';
import { backupCoverage } from './backup-coverage.js';
import { recoveryCheckpointView } from './recovery-checkpoint.js';
import { gmailNotificationStatus, sendGmailNotification } from "./notification-gmail.js";
// 通知状態はDOの直列処理内で更新する。本文やアカウント識別子を受け取らない。
const storeKey = 'security:monitor';
const minute = 60_000;
const windowMs = 5 * minute;
const cooldownMs = 24 * 60 * minute;
const retentionMs = 7 * cooldownMs;
// Gmailは更新10秒・本人照合8秒・送信8秒に、状態保存の余裕を加える。
const deliveryTimeoutMs = 30_000;
const rules = {
  cronRecovered:{threshold:1,label:"毎時処理が再び完走しました。個別サービスの状態は取得状況で確認してください"},
  capacityRecovered:{threshold:1,label:"バックアップ保存枠の警告が解消し、新しい保存を照合しました"},
  cronStopped: {threshold:1, label:'毎時処理の完走を150分以上確認できません。取得状況を確認してください'},
  denied: {threshold:20, label:'認証・認可の拒否が増加しています'},
  volume: {threshold:300, label:'APIの取得回数が増加しています'},
  server: {threshold:5, label:'サーバーエラーが続いています'},
  scheduled: {threshold:1, label:'定期処理に失敗しました'},
  backupCapacity: {threshold:1, label:'バックアップの保存枠を確認してください。空き枠を確保できないと新規保存が停止します'},
  test: {threshold:1, label:'通知経路の検証です'},
};
async function load(storage, now) {
  const state = await storage.get(storeKey) || {buckets:{},alerts:[]};
  state.alerts = state.alerts.filter(item => now-item.createdAt < retentionMs);
  if(state.receiptCheck && now-state.receiptCheck.at>=retentionMs){
    delete state.receiptCheck;
    delete state.receiptCursor;
  }
  return state;
}
export async function recordMonitorSignal(storage, kind, now = Date.now()) {
  if (!Object.hasOwn(rules,kind)) throw new Error('Unknown monitoring signal');
  const state = await load(storage,now);
  const bucket = state.buckets[kind];
  const current = !bucket || bucket.until <= now ? {until:now+windowMs,count:0} : bucket;
  current.count = Math.min(current.count+1,rules[kind].threshold);
  state.buckets[kind] = current;
  if (current.count >= rules[kind].threshold && !state.alerts.some(item=>item.kind===kind && !item.recoveredAt && now-item.createdAt<cooldownMs)) {
    state.alerts.push({id:crypto.randomUUID(),kind,createdAt:now,status:'pending',attempts:0,nextAt:now});
    state.alerts = state.alerts.slice(-40);
  }
  await storage.put(storeKey,state);
}
export async function observeResponse(storage, path, status, method, now = Date.now()) {
  const protectedPath = path.startsWith('/api/') || path === '/auth/callback' || path === '/auth/login';
  if (!protectedPath) return;
  if ([401,403,429].includes(status)) await recordMonitorSignal(storage,'denied',now);
  if (status >= 500) await recordMonitorSignal(storage,'server',now);
  if (path.startsWith('/api/') && method === 'GET' && status === 200) await recordMonitorSignal(storage,'volume',now);
}
function configured(env) {
  const address = value => typeof value === 'string' && value.length <= 254 && /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(value);
  return env.SECURITY_ALERTS_ENABLED === 'true' && typeof env.SECURITY_EMAIL?.send === 'function' && address(env.SECURITY_ALERT_FROM) && address(env.SECURITY_ALERT_TO);
}
export async function monitoringView(env,storage,now=Date.now()) {
  const state = await load(storage,now);
  const gmail=await gmailNotificationStatus(env,storage);
  return {receiptCheck:state.receiptCheck || null,gmailRequired:env.SECURITY_ALERT_PROVIDER==="gmail" && env.SECURITY_ALERTS_ENABLED==="true",coverage:await backupCoverage(storage),backup:await scheduledBackupView(env,storage,now),recovery:await recoveryCheckpointView(storage,now),configured:env.SECURITY_ALERT_PROVIDER==='gmail' ? env.SECURITY_ALERTS_ENABLED==='true' && gmail.connected : configured(env),gmail,alerts:state.alerts.map(item=>({...item,label:rules[item.kind].label})),
    limits:'5分で認証拒否20回・取得300回・サーバーエラー5回、定期処理失敗1回。同種通知は24時間に1件（暫定）。'};
}
export async function deliverSecurityAlert(env,storage,now=Date.now(),{onlyTest=false,send=fetch}={}) {
  const state = await load(storage,now);
  // 無通知設定でも毎時掃除し、期限を過ぎた警告を残し続けない。
  await storage.put(storeKey,state);
  const gmail=env.SECURITY_ALERTS_ENABLED==='true' && env.SECURITY_ALERT_PROVIDER==='gmail' && (await gmailNotificationStatus(env,storage)).connected;
  if (env.SECURITY_ALERT_PROVIDER==='gmail' ? !gmail : !configured(env)) return;
  if(!onlyTest && state.lastDeliveryAttempt && now-state.lastDeliveryAttempt<60*minute)return;
  const due = state.alerts.filter(item=>!item.recoveredAt && item.status==='pending' && item.nextAt<=now && (!onlyTest || item.kind==='test'));
  const alert = due.find(item=>item.kind==="cronStopped") || due[0];
  if (!alert) return;
  // 外部送信の直前に結果不明を保存。再起動・応答消失で無条件に再送しない。
  alert.status='unknown'; alert.attempts++; alert.lastAttempt=now;state.lastDeliveryAttempt=now;
  await storage.put(storeKey,state);
  let expired=false;
  let stage=gmail?"preparing":"sending";
  const deliver=message=>gmail ? sendGmailNotification(env,storage,message,now,send,value=>{
    if(expired)throw new Error("Delivery expired");
    stage=value;
  }) : env.SECURITY_EMAIL.send(message);
  let timer;
  try {
    const result = await Promise.race([
      deliver({from:env.SECURITY_ALERT_FROM,to:env.SECURITY_ALERT_TO,
        subject:alertSubject,
        text:`${rules[alert.kind].label}\n検知日時: ${new Date(alert.createdAt).toISOString()}\n通知ID: ${alert.id}\n本人用サイトの接続と設定から状況を確認してください。\nこれは到達確認済みを意味しません。`}),
      new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(new Error('timeout'));},deliveryTimeoutMs);}),
    ]);
    if (typeof result?.messageId === 'string' && result.messageId.length) {
      alert.status='accepted'; alert.acceptedAt=now;
    }
  } catch(error) {
    // 送信前の失敗と、送信済みか判別できない通信障害を区別する。
    if(gmail){
      alert.failureStage=stage;
      // OAuthの生応答や例外文は保存しない。
      if(stage==="refresh"){
        alert.refreshReason=["authentication","network","oauth"].includes(error?.code)
          ? error.code : "other";
      }
      if(stage!=="sending")alert.status="failed";
    }
    // 明示された受付前の制限だけ再試行する。生エラーに宛先・秘密が含まれる可能性があるため保存しない。
    if (['E_RATE_LIMIT_EXCEEDED','E_DAILY_LIMIT_EXCEEDED','E_EMAIL_SENDING_NOT_READY'].includes(error?.code)) {
      alert.status=alert.attempts<3 ? 'pending' : 'failed';
      alert.nextAt=now + (2 ** (alert.attempts-1)) * 60 * minute;
    }
  } finally { clearTimeout(timer); }
  await storage.put(storeKey,state);
}


// 確認済みは閲覧記録のみ。未配信の送信・再送制御は変更しない。
export async function acknowledgeAlert(storage,id,now=Date.now()){
  const state=await load(storage,now);
  const item=state.alerts.find(a=>a.id===id);
  if(!item || typeof id!=="string")throw new InputError("通知履歴を再取得してください");
  item.acknowledgedAt ??= now;
  await storage.put(storeKey,state);
}

// 原因が特定できた障害だけを復旧扱いにする。
export async function recordRecovery(storage,kind,now=Date.now()){
  const recovered={cronStopped:"cronRecovered",backupCapacity:"capacityRecovered"}[kind];
  if(!recovered)throw new InputError("復旧対象が不正です");
  const state=await load(storage,now);
  const open=state.alerts.filter(a=>a.kind===kind&&!a.recoveredAt);
  if(!open.length)return;
  for(const alert of open)alert.recoveredAt=now;
  await storage.put(storeKey,state);
  await recordMonitorSignal(storage,recovered,now);
}


// 送信処理から独立した読み取り専用の照合。未検出・API失敗では再送しない。
export async function verifyAlertReceipts(env,storage,now=Date.now(),send=fetch,manual=false){
  if(env.SECURITY_ALERT_PROVIDER!=="gmail" || env.SECURITY_ALERTS_ENABLED!=="true")return;
  const state=await load(storage,now);
  const previous=state.receiptCheck;
  if(previous && now-previous.at<(manual?minute:55*minute))return;
  const alerts=state.alerts.filter(item=>!item.receivedAt && ["unknown","accepted"].includes(item.status));
  if(!alerts.length)return;
  let result;
  try {
    result=await lookupReceipts(env,storage,alerts,send,state.receiptCursor);
  } catch {
    result={status:"error"};
  }
  let matched=0;
  for(const item of alerts){
    if(result.ids?.has(item.id)){
      item.receivedAt=now;
      matched++;
    }
  }
  state.receiptCursor=result.next || null;
  state.receiptCheck={at:now,source:manual?"manual":"cron",status:result.status,matched,checked:alerts.length};
  await storage.put(storeKey,state);
}
