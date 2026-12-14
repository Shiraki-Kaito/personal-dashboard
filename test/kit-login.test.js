import test from "node:test";
import assert from "node:assert/strict";
import { loginOnce } from "../scripts/kit-login.mjs";
const url = "https://navi.mars.kanazawa-it.ac.jp/portal/student";
function fixture({ logged = false, valid = true, fail = false, networkFailsOnce = false } = {}) {
  let blocked = false,
    reads = 0,
    clicks = 0,
    closed = 0,
    saved = 0;
  const page = {
    evaluate: async () => valid,
    locator: () => ({
      fill: async () => {},
      click: async () => {
        clicks++;
      },
    }),
    waitForURL: async () => {
      if (fail) throw Error("secret");
    },
    content: async () => "ok",
    close: async () => {
      closed++;
    },
  };
  const session = {
    isLoggedIn: async () => logged,
    launch: async () => ({ newPage: async () => page }),
    goto: async () => {if(networkFailsOnce){networkFailsOnce=false;throw Error('offline');}},
    saveCookies: async () => {
      saved++;
    },
  };
  const state = {
    blocked: async () => blocked,
    block: async () => {
      blocked = true;
    },
    clear: async () => {
      blocked = false;
    },
  };
  const credentials = async () => {
    reads++;
    return { username: "fixture", password: "fixture-only" };
  };
  return {
    run: () => loginOnce(session, credentials, state, url, () => true),
    stats: () => ({ blocked, reads, clicks, closed, saved }),
  };
}
test("既存認証と画面不一致は資格情報を取得しない", async () => {
  for (const options of [{ logged: true }, { valid: false }]) {
    const f = fixture(options);
    await f.run();
    assert.equal(f.stats().reads, 0);
    assert.equal(f.stats().clicks, 0);
  }
});
test("応答不明は後続実行でも再送せず停止する", async () => {
  const f = fixture({ fail: true });
  assert.equal(await f.run(), "manual-required");
  assert.equal(await f.run(), "manual-required");
  assert.equal(f.stats().reads, 1);
  assert.equal(f.stats().clicks, 1);
  assert.equal(f.stats().blocked, true);
});
test("成功を確認してからセッションを保存し停止記録を解除する", async () => {
  const f = fixture();
  assert.equal(await f.run(), "authenticated");
  assert.deepEqual(f.stats(), {
    blocked: false,
    reads: 1,
    clicks: 1,
    closed: 1,
    saved: 1,
  });
});
test('認証切れ後の通信失敗は送信せず、通信復旧後に一度だけログインする', async()=>{
 const f=fixture({networkFailsOnce:true});
 assert.equal(await f.run(),'manual-required');
 assert.equal(f.stats().reads,0);
 assert.equal(f.stats().blocked,false);
 assert.equal(await f.run(),'authenticated');
 assert.equal(f.stats().clicks,1);
});
