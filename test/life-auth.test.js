import test from 'node:test';
import assert from 'node:assert/strict';
import {connectLife,lifeToken,lifeConnectionView,disconnectLife} from '../src/life-auth.js';
import {ownerId} from '../src/github.js';
const env={LIFE_CLIENT_ID:'life-client',LIFE_CLIENT_SECRET:'fixture-secret'};
const origin='https://dashboard.test',session={key:'owner-session'};
const grant={scope:'repo project offline_access',access_token:'fixture-life-token',refresh_token:'fixture-refresh',expires_in:3600,refresh_token_expires_in:86400};
function store(){const values=new Map();return {get:async k=>structuredClone(values.get(k)),put:async(k,v)=>values.set(k,structuredClone(v)),delete:async k=>values.delete(k)};}
async function flow(storage){
 const start=await connectLife(new Request(origin+'/auth/life/start'),env,storage,session);
 const {authorizeUrl}=await start.json(),url=new URL(authorizeUrl);
 assert.equal(url.searchParams.get('client_id'),env.LIFE_CLIENT_ID);assert.equal(url.searchParams.get('scope'),'repo project offline_access');assert.equal(url.searchParams.get('code_challenge_method'),'S256');
 return new Request(origin+'/auth/life/callback?code=fixture&state='+url.searchParams.get('state'),{headers:{Cookie:start.headers.get('Set-Cookie').split(';')[0]}});
}
test('life専用認可はPKCE・state・セッションに結び付き、既存ログインを変えない',async()=>{
 const storage=store();await storage.put('session',{token:'existing'});await storage.put('automation:connection',{token:'existing-auto'});
 const request=await flow(storage);let calls=0;
 const send=async url=>{calls++;return Response.json(url.includes('/access_token')?grant:{node_id:ownerId});};
 await assert.rejects(connectLife(request,env,storage,{key:'other'},send),/最初/);assert.equal(calls,0);
 assert.equal((await connectLife(request,env,storage,session,send)).status,303);
 await assert.rejects(connectLife(request,env,storage,session,send),/最初/);
 assert.deepEqual(await storage.get('session'),{token:'existing'});assert.deepEqual(await storage.get('automation:connection'),{token:'existing-auto'});
 const view=await lifeConnectionView(env,storage);assert.equal(view.state,'connected');assert.ok(!JSON.stringify(view).includes('fixture-life-token'));
});
test('別人・余分な権限・期限なしのトークンを拒否する',async()=>{
 for(const [override,owner] of [[{},'other'],[{scope:'repo admin:org'},ownerId],[{expires_in:undefined},ownerId]]){
  const storage=store(),request=await flow(storage);
  await assert.rejects(connectLife(request,env,storage,session,async url=>Response.json(url.includes('/access_token')?{...grant,...override}:{node_id:owner})));
  assert.equal((await lifeConnectionView(env,storage)).state,'disconnected');
 }
});
test('lifeだけを更新し、更新応答喪失後に再送しない。解除は自動連携も停止',async()=>{
 const storage=store(),request=await flow(storage),now=Date.now();
 await connectLife(request,env,storage,session,async url=>Response.json(url.includes('/access_token')?grant:{node_id:ownerId}),now);
 let refreshes=0;
 const lost=async()=>{refreshes++;throw Error('lost');};
 await assert.rejects(lifeToken(env,storage,lost,now+3600000));
 await assert.rejects(lifeToken(env,storage,lost,now+3600001));assert.equal(refreshes,1);
 assert.equal((await lifeConnectionView(env,storage)).state,'refresh-unknown');
 await storage.put('life:config',{enabled:true,projectId:'p'});await disconnectLife(storage);
 assert.equal((await storage.get('life:config')).enabled,false);assert.equal((await lifeConnectionView(env,storage)).state,'disconnected');
});

test('既存ログインと同じOAuth Client IDを流用できない',async()=>{
 const storage=store(),same={...env,GITHUB_CLIENT_ID:env.LIFE_CLIENT_ID};
 assert.equal((await lifeConnectionView(same,storage)).configured,false);
 await assert.rejects(connectLife(new Request(origin+'/auth/life/start'),same,storage,session),/設定/);
});
