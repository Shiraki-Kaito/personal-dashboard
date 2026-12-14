import {sessionFetch} from './session-connection.js';
const el=id=>document.getElementById(id);
let busy=false,ticket=null,view=null;
let migrationTicket=null;
const time=value=>value?new Date(value).toLocaleString('ja-JP'):'未実施';
function controls(){
 for(const id of ['lifeConnect','lifeDisconnect','lifeSave','lifeRun','lifePreview','lifeLink','lifePrimary','lifeMigrationList','lifeMigrationPreview','lifeMigrate'])el(id).disabled=busy;
 el('lifeConnect').disabled ||= !view?.connection.configured;
 el('lifeDisconnect').disabled ||= view?.connection.state==='disconnected';
 for(const id of ['lifeRun','lifePreview','lifeLink'])el(id).disabled ||= view?.connection.state!=='connected';
 el('lifeRun').disabled ||= !view?.config.enabled;
 for(const id of ['lifePrimary','lifeMigrationList','lifeMigrationPreview','lifeMigrate'])el(id).disabled ||= view?.connection.state!=='connected';
 el('lifePrimary').disabled ||= !!view?.config.issuePrimary;
 el('lifeMigrate').disabled ||= !view?.config.issuePrimary;
}
function render(data){
 view=data;
 el('lifeStatus').textContent=!data.connection.configured?'専用OAuthのサーバー設定待ちです':data.connection.state==='connected'?'life専用接続済み・アクセストークン期限 '+time(data.connection.expiresAt):'未接続または再認可が必要です';
 el('lifeProject').replaceChildren(...data.projects.map(project=>{const option=document.createElement('option');option.value=project.id;option.textContent=project.title;return option;}));
 if(data.config.projectId)el('lifeProject').value=data.config.projectId;
 el('lifeEnabled').checked=data.config.enabled;
 el('lifePrimaryStatus').textContent=data.config.issuePrimary?'新規の自動タスクはlifeのIssueへ保存します。既存タスクは下のプレビューから移行できます。':'新規の自動タスクは現在Projectの下書きへ保存しています。';
 if(data.run)el('lifeResult').textContent=`最終試行 ${time(data.run.lastAttempt)} / 最終成功 ${time(data.run.lastSuccess)} / 未完了・taskラベル対象 ${data.run.total??'未確認'}件・関連付け確認 ${data.run.linked??'未確認'}件・結果未確認 ${data.run.unknown??0}件・続き ${data.run.remaining??0}件${data.run.error?' / '+data.run.error:''}`;
 if(data.run?.states)el('lifeResult').textContent+=` / 状態照合 ${data.run.states.checked}件・要確認 ${data.run.states.attention}件・次回照合 ${data.run.states.remaining}件`;
 controls();
}
async function request(path,input){
 const response=await sessionFetch(path,input===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
 const result=await response.json();if(!response.ok)throw Error(result.error||'life連携に失敗しました');return result;
}
async function act(fn){
 if(busy)return;busy=true;controls();el('lifeResult').textContent='';
 try{await fn();}catch(error){el('lifeResult').textContent=error.message;}
 finally{busy=false;controls();}
}
el('lifeConnect').onclick=()=>act(async()=>{const result=await request('/auth/life/start',{});const target=new URL(result.authorizeUrl);if(target.origin!=='https://github.com'||target.pathname!=='/login/oauth/authorize')throw Error('認可先を確認できません');location.assign(target.href);});
el('lifeDisconnect').onclick=()=>act(async()=>{render(await request('/api/life',{action:'disconnect'}));el('lifeResult').textContent='接続を解除しました。GitHub側の認可も不要ならGitHubの設定から取り消してください。';});
el('lifeSave').onclick=()=>act(async()=>{render(await request('/api/life',{action:'configure',projectId:el('lifeProject').value,enabled:el('lifeEnabled').checked}));ticket=null;el('lifeLink').hidden=true;el('lifeResult').textContent='連携設定を保存しました';});
el('lifeRun').onclick=()=>act(async()=>render(await request('/api/life',{action:'run'})));
el('lifeNumber').oninput=()=>{ticket=null;el('lifeLink').hidden=true;};
el('lifePreview').onclick=()=>act(async()=>{ticket=null;el('lifeLink').hidden=true;const result=await request('/api/life',{action:'preview',number:Number(el('lifeNumber').value)});ticket=result.ticket;el('lifePreviewText').textContent=`#${result.issue.number} ${result.issue.title} / ${result.issue.state} / ${result.itemId?'既に関連付け済み':'選択Projectに追加'}。Issue本文や状態は変更しません。`;el('lifeLink').hidden=false;});
el('lifeLink').onclick=()=>act(async()=>{const result=await request('/api/life',{action:'link',ticket});el('lifePreviewText').textContent=result.phase==='confirmed'?'GitHubへの関連付けを再取得して確認しました':result.phase==='archived'?'既存項目はアーカイブ済みです。追加しません':'結果未確認です。再度押した場合も照合のみ行い、追加を再送しません';document.dispatchEvent(new CustomEvent('dashboard:refresh'));});
await act(async()=>render(await request('/api/life')));
el('lifePrimary').onclick=()=>act(async()=>{render(await request('/api/life',{action:'primary'}));document.dispatchEvent(new CustomEvent('dashboard:life-config'));el('lifeResult').textContent='今後の自動登録先をlifeへ切り替えました。既存タスクはまだ変換していません。';});
el('lifeMigrationList').onclick=()=>act(async()=>{const result=await request('/api/life',{action:'migration-list'});el('lifeMigrationItem').replaceChildren(...result.items.map(item=>{const option=document.createElement('option');option.value=item.id;option.textContent=item.title;return option;}));migrationTicket=null;el('lifeMigrate').hidden=true;el('lifeMigrationText').textContent=`移行候補 ${result.items.length}件`;});
el('lifeMigrationItem').onchange=()=>{migrationTicket=null;el('lifeMigrate').hidden=true;};
el('lifeMigrationPreview').onclick=()=>act(async()=>{migrationTicket=null;el('lifeMigrate').hidden=true;const result=await request('/api/life',{action:'migration-preview',itemId:el('lifeMigrationItem').value});migrationTicket=result.ticket;const status=result.fields.options?.find(option=>option.id===result.fields.status)?.name||'未設定';el('lifeMigrationText').textContent=`${result.content.title}\n状態: ${status}\n期限: ${result.fields.due||'なし'}\n保存先: Shiraki-Kaito/life（非公開）\n\n${result.content.body||''}`;el('lifeMigrate').hidden=false;});
el('lifeMigrate').onclick=()=>act(async()=>{const result=await request('/api/life',{action:'migrate',ticket:migrationTicket});el('lifeMigrationText').textContent=result.phase==='confirmed'?`移行と状態・期限の保持を確認しました。\n${result.content.url}`:'変換結果は未確認または競合です。同じボタンで照合のみ再実行できます。';document.dispatchEvent(new CustomEvent('dashboard:refresh'));});
