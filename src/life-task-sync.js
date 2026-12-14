import {github, RemoteError} from './github.js';

const closeMutation = `mutation($input:CloseIssueInput!){closeIssue(input:$input){issue{id state}}}`;
const reopenMutation = `mutation($input:ReopenIssueInput!){reopenIssue(input:$input){issue{id state}}}`;
const belongsToLife = issue => issue?.id && /^https:\/\/github\.com\/Shiraki-Kaito\/life\/issues\/[1-9]\d*$/.test(issue.url || '');
export function completedStatusIds(config, options = []) {
  // 既存ホームと同じ規約。設定が省略されたProjectは実取得したDone/完了を使う。
  const ids = config.completed_options || options.filter(option=>['Done','完了'].includes(option.name)).map(option=>option.id);
  if (!ids.length || ids.some(id=>!options.some(option=>option.id===id))) throw new RemoteError('完了状態の設定を確認できません');
  return ids;
}

// Projectの更新後も、Issueの状態が一致するまで同期完了にしない。
export function lifeTaskApi(config, request, storage) {
  const api = github(config,request);
  return {...api, isApplied(pending, remote) {
    return pending.field !== 'status' || !belongsToLife(pending.base?.issue) ||
      (remote.issue?.id === pending.base.issue.id && remote.issue.state === (completedStatusIds(config,remote.options).includes(pending.value) ? 'CLOSED' : 'OPEN'));
  }, needsFinish(pending, remote) {
    return pending.field === 'status' && belongsToLife(pending.base?.issue) &&
      (remote.issue?.id !== pending.base.issue.id || remote.issue.state !== (completedStatusIds(config,remote.options).includes(pending.value) ? 'CLOSED' : 'OPEN'));
  }, async finish(pending, remote) {
    if (pending.field !== 'status' || !belongsToLife(pending.base?.issue)) return;
    if (!belongsToLife(remote.issue) || remote.issue.id !== pending.base.issue.id) throw new RemoteError('Issueの関連付けが変更されました');
    const desired = completedStatusIds(config,remote.options).includes(pending.value) ? 'CLOSED' : 'OPEN';
    const key = `life:status:${config.project}:${config.item}`;
    if (remote.issue.state === desired) { await storage.put(key,{operation:pending.id,phase:'confirmed'}); return; }
    if (remote.issue.updatedAt !== pending.base.issue.updatedAt || remote.due !== pending.base.due)
      throw new RemoteError('Issueまたは期限が変更されました。上書きを停止しました');
    const previous = await storage.get(key);
    if (previous?.operation === pending.id && previous.phase === 'unknown') throw new RemoteError('Issue更新の結果未確認です。GitHubの状態を確認してください。自動再送はしません');
    await storage.put(key,{operation:pending.id,phase:'unknown'});
    try { await request(desired === 'CLOSED' ? closeMutation : reopenMutation,{input:{issueId:remote.issue.id}},false); } catch { /* 読み戻しで成否を確認する。 */ }
    const verified = await api.read();
    if (verified.issue?.id !== remote.issue.id || verified.issue.state !== desired || verified.status !== pending.value || verified.due !== remote.due)
      throw new RemoteError('IssueとProjectの状態が一致していません。未同期操作を保持しています');
    await storage.put(key,{operation:pending.id,phase:'confirmed'});
  }};
}
