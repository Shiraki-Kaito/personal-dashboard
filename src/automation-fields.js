import { github } from "./github.js";
import {lifeTaskApi} from './life-task-sync.js';
import { synchronize } from "./sync.js";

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
    await storage.put(key, saved);
  }
  return { complete: true };
}
