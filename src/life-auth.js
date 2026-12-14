import {connectionView, storeAutomationGrant, automationToken} from './automation-connection.js';
import {InputError} from './sync.js';
const policy={key:'auth:lifeConnection',scope:'repo'};
const flowKey='auth:lifeFlow';
const cookieName='__Host-dashboard_life';
const encode=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
const random=()=>encode(crypto.getRandomValues(new Uint8Array(32)));
const digest=async text=>encode(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))));
const cookie=(value,age)=>`${cookieName}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`;
function configured(env){return !!env.LIFE_CLIENT_ID&&!!env.LIFE_CLIENT_SECRET&&env.LIFE_CLIENT_ID!==env.GITHUB_CLIENT_ID;}
function environment(env){return {...env,GITHUB_CLIENT_ID:env.LIFE_CLIENT_ID,GITHUB_CLIENT_SECRET:env.LIFE_CLIENT_SECRET};}
export async function lifeConnectionView(env,storage){
 return {configured:configured(env),...await connectionView(storage,policy)};
}
export async function lifeToken(env,storage,send=fetch,now=Date.now()){
 if(!configured(env))throw new InputError('life専用OAuthのサーバー設定が必要です');
 try{return await automationToken(environment(env),storage,now,send,policy);}
 catch{throw new InputError('life専用GitHub接続を確認できません。再接続してください');}
}
export async function disconnectLife(storage){
 await storage.delete(policy.key);await storage.delete(flowKey);
 const config=await storage.get('life:config');if(config)await storage.put('life:config',{...config,enabled:false});
}
// 本人セッションとOriginの検証後にだけ呼ぶ。既存ログインのCookie・トークンには触れない。
export async function connectLife(request,env,storage,session,send=fetch,now=Date.now()){
 if(!configured(env))throw new InputError('LIFE_CLIENT_ID・LIFE_CLIENT_SECRETの設定が必要です');
 const url=new URL(request.url),callback=url.origin+'/auth/life/callback';
 if(url.pathname==='/auth/life/start'){
  const state=random(),verifier=random();
  await storage.put(flowKey,{digest:await digest(state+'.'+verifier),expires:now+600000,sessionKey:session.key});
  const authorize=new URL('https://github.com/login/oauth/authorize');
  authorize.search=new URLSearchParams({client_id:env.LIFE_CLIENT_ID,redirect_uri:callback,scope:'repo project offline_access',login:'Shiraki-Kaito',state,code_challenge:await digest(verifier),code_challenge_method:'S256'});
  return Response.json({authorizeUrl:authorize.href},{headers:{'Set-Cookie':cookie(state+'.'+verifier,600),'Cache-Control':'no-store'}});
 }
 const storedCookie=(request.headers.get('Cookie')||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1)||'';
 const [state,verifier]=storedCookie.split('.');
 const flow=await storage.get(flowKey);
 if(!flow||flow.expires<=now||flow.sessionKey!==session.key||!state||!verifier||url.searchParams.get('state')!==state||!url.searchParams.get('code')||flow.digest!==await digest(storedCookie))throw new InputError('lifeの認可を最初からやり直してください');
 await storage.delete(flowKey);
 const response=await send('https://github.com/login/oauth/access_token',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json'},body:new URLSearchParams({client_id:env.LIFE_CLIENT_ID,client_secret:env.LIFE_CLIENT_SECRET,code:url.searchParams.get('code'),code_verifier:verifier,redirect_uri:callback})});
 if(!response.ok)throw new InputError('lifeの認可交換に失敗しました');
 await storeAutomationGrant(environment(env),storage,await response.json(),send,now,policy);
 return new Response(null,{status:303,headers:{Location:'/', 'Set-Cookie':cookie('',0),'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
}
