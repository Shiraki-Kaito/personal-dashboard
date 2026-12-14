import {automationToken} from './automation-connection.js';
import {lifeToken} from './life-auth.js';

// lifeを保存先にした後は、接続失効時に旧権限へ戻してDraftを作成しない。
export async function registrationToken(env, storage, now = Date.now(), send = fetch) {
  const config = await storage.get('life:config');
  return config?.issuePrimary ? lifeToken(env,storage,send,now) : automationToken(env,storage,now,send);
}
