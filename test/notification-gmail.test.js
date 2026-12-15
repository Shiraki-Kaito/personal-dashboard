import test from "node:test";
import assert from "node:assert/strict";
import {
  gmailNotificationConnect,
  gmailNotificationStatus,
  notificationAuthorizationError,
  sendGmailNotification,
  disconnectGmailNotification,
} from "../src/notification-gmail.js";
import {
  verifyAlertReceipts,
  recordMonitorSignal,
  deliverSecurityAlert,
  monitoringView,
} from "../src/security-monitor.js";
const email = "fictional-notification-fixture@gmail.com";
const env = {
  GOOGLE_CLIENT_ID: "123-fixture.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "fixture",
  SECURITY_ALERT_TO: email,
  SECURITY_ALERTS_ENABLED: "true",
  SECURITY_ALERT_PROVIDER: "gmail",
};
const grant = {
  access_token: "fixture-token",
  refresh_token: "fixture-refresh",
  expires_in: 3600,
  scope:
    "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/userinfo.email",
};
function storage() {
  const data = new Map();
  return {
    get: async (k) => structuredClone(data.get(k)),
    put: async (k, v) => data.set(k, structuredClone(v)),
    delete: async (k) => data.delete(k),
  };
}
async function connect(store, send) {
  const session = { key: "fixture-session" };
  const start = await gmailNotificationConnect(
    new Request("https://unit.test/auth/notifications/start", {
      method: "POST",
    }),
    env,
    store,
    session,
    send,
  );
  const auth = new URL((await start.json()).authorizationUrl);
  assert.equal(auth.searchParams.get("scope"), grant.scope);
  assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
  const request = new Request(
    "https://unit.test/auth/google/callback?code=fixture&state=" +
      auth.searchParams.get("state"),
  );
  return {
    response: await gmailNotificationConnect(
      request,
      env,
      store,
      session,
      send,
    ),
    request,
    session,
  };
}
function remote() {
  const calls = [];
  return {
    calls,
    send: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).includes("/token")) return Response.json(grant);
      if (String(url).endsWith("/userinfo"))
        return Response.json({ email, verified_email: true });
      return Response.json({ id: "fixture-message" });
    },
  };
}
test("通知専用認可は送信と本人確認だけを要求し、再利用・別セッションを拒否する", async () => {
  const store = storage(),
    api = remote();
  const flow = await connect(store, api.send);
  assert.equal(flow.response.status, 303);
  assert.equal((await gmailNotificationStatus(env, store)).connected, true);
  assert.doesNotMatch(
    JSON.stringify(await gmailNotificationStatus(env, store)),
    /fixture-token|fixture-refresh|gmail.com/,
  );
  await assert.rejects(
    gmailNotificationConnect(flow.request, env, store, flow.session, api.send),
  );
  const another = storage();
  await another.put("security:gmailFlow", {
    state: "s",
    expires: Date.now() + 60000,
    sessionKey: "other",
  });
  await assert.rejects(
    gmailNotificationConnect(
      new Request("https://unit.test/auth/google/callback?state=s&code=x"),
      env,
      another,
      flow.session,
      api.send,
    ),
  );
  await disconnectGmailNotification(store);
  assert.equal((await gmailNotificationStatus(env, store)).connected, false);
});
test("別アカウント・未検証メール・不正宛先・権限不足を拒否する", async () => {
  for (const profile of [
    { email: "other@gmail.com", verified_email: true },
    { email, verified_email: false },
  ]) {
    const store = storage();
    await assert.rejects(
      connect(store, async (url) =>
        String(url).includes("/token")
          ? Response.json(grant)
          : Response.json(profile),
      ),
    );
    assert.equal((await gmailNotificationStatus(env, store)).connected, false);
  }
  await assert.rejects(
    connect(storage(), async () =>
      Response.json({
        ...grant,
        scope: "https://www.googleapis.com/auth/gmail.readonly",
      }),
    ),
  );
  assert.equal(
    (
      await gmailNotificationStatus(
        { ...env, SECURITY_ALERT_TO: email + "\r\nBcc: other@gmail.com" },
        storage(),
      )
    ).available,
    false,
  );
});
test("宛先を固定し、送信APIだけに固定通知を渡す。到達済みとは表示しない", async () => {
  const store = storage(),
    api = remote();
  await connect(store, api.send);
  api.calls.length = 0;
  await recordMonitorSignal(store, "test");
  await deliverSecurityAlert(env, store, Date.now(), {
    onlyTest: true,
    send: api.send,
  });
  assert.equal(api.calls.length, 1);
  assert.match(api.calls[0].url, /\/messages\/send$/);
  const raw = JSON.parse(api.calls[0].options.body).raw;
  const mime = Buffer.from(raw, "base64url").toString("utf8");
  assert.ok(mime.includes("To: " + email + "\r\n"));
  assert.doesNotMatch(mime, /Bcc:|Cc:|fixture-token|fixture-refresh/);
  const view = await monitoringView(env, store);
  assert.equal(view.alerts[0].status, "accepted");
  await deliverSecurityAlert(env, store, Date.now() + 3600000, {
    onlyTest: true,
    send: api.send,
  });
  assert.equal(api.calls.length, 1);
  await assert.rejects(
    sendGmailNotification(
      env,
      store,
      { to: "other@gmail.com", subject: "test", text: "test" },
      Date.now(),
      api.send,
    ),
  );
});
test("送信応答消失は再送せず、期限切れトークンの更新失敗も再認可まで停止する", async () => {
  const store = storage(),
    api = remote();
  await connect(store, api.send);
  await recordMonitorSignal(store, "test");
  let sends = 0;
  const send = async () => {
    sends++;
    throw Error("fixture secret must not be stored");
  };
  await deliverSecurityAlert(env, store, Date.now(), { onlyTest: true, send });
  await deliverSecurityAlert(env, store, Date.now() + 3600000, {
    onlyTest: true,
    send,
  });
  assert.equal(sends, 1);
  assert.equal((await monitoringView(env, store)).alerts[0].status, "unknown");
  const credential = await store.get("security:gmailCredential");
  await store.put("security:gmailCredential", { ...credential, expires: 0 });
  await assert.rejects(
    sendGmailNotification(
      env,
      store,
      { to: email, subject: "test", text: "test" },
      Date.now(),
      send,
    ),
  );
  assert.equal((await gmailNotificationStatus(env, store)).connected, false);
  assert.doesNotMatch(
    JSON.stringify(await store.get("security:monitor")),
    /fixture secret/,
  );
});
test("試験通知は過去の本通知を送信せず、通常の送信も毎時1件に制限する", async () => {
  const store = storage(),
    api = remote();
  await connect(store, api.send);
  let now = Date.now();
  await recordMonitorSignal(store, "scheduled", now);
  await recordMonitorSignal(store, "test", now);
  await deliverSecurityAlert(env, store, now, {
    onlyTest: true,
    send: api.send,
  });
  let state = await monitoringView(env, store, now);
  assert.equal(
    state.alerts.find((x) => x.kind === "scheduled").status,
    "pending",
  );
  await deliverSecurityAlert(env, store, now + 1, { send: api.send });
  state = await monitoringView(env, store, now + 1);
  assert.equal(
    state.alerts.find((x) => x.kind === "scheduled").status,
    "pending",
  );
});

test("期限直前だけ通知トークンを更新し、保存後は新トークンを再利用する", async () => {
  for (const rotate of [false, true]) {
    const store = storage(), api = remote();
    await connect(store, api.send);
    const original = await store.get("security:gmailCredential");
    const now = original.expires - 60000;
    let refreshes = 0, identities = 0, sends = 0;
    const send = async (url, options) => {
      if (String(url).includes("/token")) {
        refreshes++;
        const body = new URLSearchParams(options.body);
        assert.equal(body.get("grant_type"), "refresh_token");
        assert.equal(body.get("refresh_token"), original.refresh);
        return Response.json({access_token:"fixture-renewed",expires_in:3600,...(rotate ? {refresh_token:"fixture-rotated"} : {})});
      }
      if (String(url).endsWith("/userinfo")) {
        identities++;
        assert.equal(options.headers.Authorization, "Bearer fixture-renewed");
        return Response.json({email,verified_email:true});
      }
      assert.match(String(url), /\/messages\/send$/);
      sends++;
      assert.equal(options.headers.Authorization, "Bearer fixture-renewed");
      return Response.json({id:"fixture-renewed-message"});
    };
    const message = {to:email,subject:"fixture",text:"fixture"};
    await sendGmailNotification(env,store,message,now-1,api.send);
    assert.equal((await store.get("security:gmailCredential")).lastRefresh, undefined);
    await sendGmailNotification(env,store,message,now,send);
    const saved = await store.get("security:gmailCredential");
    assert.equal(saved.refresh,rotate ? "fixture-rotated" : original.refresh);
    assert.equal(saved.expires,now+3600000);
    assert.equal(saved.invalid,false);
    assert.equal((await gmailNotificationStatus(env,store)).lastRefresh,now);
    await sendGmailNotification(env,store,message,now+1,send);
    assert.deepEqual({refreshes,identities,sends},{refreshes:1,identities:1,sends:2});
  }
});


import {notificationWarning} from "../src/health-summary.js";
test("送信前の認可更新失敗は結果不明と区別し、過去分を送らない", async()=>{
  const store=storage();
  await connect(store,remote().send);
  const now=Date.now()+3600000;
  await recordMonitorSignal(store,"scheduled",now);
  let calls=0;
  await deliverSecurityAlert(env,store,now,{send:async()=>{calls++;throw Error("private-error")}});
  const item=(await store.get("security:monitor")).alerts[0];
  assert.equal(item.status,"failed");
  assert.equal(item.failureStage,"refresh");
  assert.equal(item.refreshReason,"network");
  assert.equal(calls,1);
  await connect(store,remote().send);
  await deliverSecurityAlert(env,store,now+3600000,{send:async()=>calls++});
  assert.equal(calls,1);
});

test("遅延到達を通知IDと検知時刻で照合。誤一致・送信済みだけ・失敗は到達にしない",async()=>{
  for(const mode of ["match","unknown","sent","wrongId","wrongTime","wrongAccount","offline","partial","unavailable"]){
    const store=storage(),now=Date.now();
    await connect(store,remote().send);
    await recordMonitorSignal(store,"scheduled",now);
    await deliverSecurityAlert(env,store,now,{send:mode==="unknown"?async()=>{throw Error()}:remote().send});
    const item=(await store.get("security:monitor")).alerts[0];
    if(mode!=="unavailable")await store.put("agenda:accounts",[{id:"a",email}]);
    await store.put("agenda:credential:a",{token:"fixture",expires:now+3600000});
    const calls=[];
    let page;
    const send=async(url,options)=>{
      calls.push(options.method);
      if(mode==="offline")return new Response("",{status:403});
      if(url.pathname.endsWith("/profile"))return Response.json({emailAddress:mode==="wrongAccount"?"other":email});
      if(url.pathname.endsWith("/messages"))page=url.searchParams.get("pageToken");
      if(url.pathname.endsWith("/messages"))return Response.json({messages:[{id:"abc"}],nextPageToken:mode==="partial"?"next":undefined});
      return Response.json({labelIds:mode==="sent"?["SENT"]:["SENT","INBOX"],
        snippet:"検知日時: "+new Date(now+(mode==="wrongTime"?1:0)).toISOString()+" 通知ID: "+(["wrongId","partial"].includes(mode)?crypto.randomUUID():item.id)+" private-fixture"});
    };
    const later=now+86400000;
    await verifyAlertReceipts(env,store,later,send);
    const view=await monitoringView(env,store,later);
    assert.equal(view.receiptCheck.source,"cron");
    const ok=["match","unknown"].includes(mode);
    assert.equal(!!view.alerts[0].receivedAt,ok,mode);
    assert.equal(!!notificationWarning(view,later),!ok,mode);
    assert.ok(calls.every(method=>method==="GET"));
    if(mode==="partial")assert.equal(view.receiptCheck.status,"limited");
    if(mode==="wrongAccount")assert.equal(calls.length,1);
    if(mode==="unavailable")assert.equal(calls.length,0);
    assert.doesNotMatch(JSON.stringify(await store.get("security:monitor")),/private-fixture|gmail.com/);
    const count=calls.length;
    await verifyAlertReceipts(env,store,later+1,send,true);
    assert.equal(calls.length,count);
    if(mode==="partial"){
      assert.doesNotMatch(JSON.stringify(view),/receiptCursor/);
      await verifyAlertReceipts(env,store,later+60000,send,true);
      assert.equal(page,"next");
      assert.equal((await monitoringView(env,store,later+60000)).receiptCheck.source,"manual");
    }
  }
});

test("更新認可の拒否は通信失敗と区別し、再接続まで停止する",async()=>{
  const store=storage();
  await connect(store,remote().send);
  const now=Date.now()+3600000;
  await recordMonitorSignal(store,"scheduled",now);
  let calls=0;
  const send=async()=>{
    calls++;
    return Response.json({error:"invalid_grant",error_description:"private-fixture"},{status:400});
  };
  await deliverSecurityAlert(env,store,now,{send});
  const view=await monitoringView(env,store,now);
  assert.equal(view.alerts[0].refreshReason,"authentication");
  assert.equal(view.gmail.connected,false);
  assert.doesNotMatch(JSON.stringify(view),/private-fixture/);
  assert.equal(calls,1);
});

test("スマホの認可エラーはUTF-8で表示し、設定APIはJSONを返す",async()=>{
  const failure=Object.assign(new Error("private-fixture"),{code:"network"});
  const page=notificationAuthorizationError(failure,"GET");
  assert.match(page.headers.get("Content-Type"),/text\/plain; charset=utf-8/);
  assert.equal(page.status,409);
  const message=await page.text();
  assert.match(message,/Googleとの通信/);
  assert.doesNotMatch(message,/private-fixture/);
  assert.deepEqual(await notificationAuthorizationError(failure,"POST").json(),{error:message});
});
