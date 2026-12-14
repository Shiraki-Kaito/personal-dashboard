import {sessionFetch} from './session-connection.js';
import {taskCategories} from './task-categories.js';
const el=id=>document.getElementById(id);
let submitting=false, pending=null, ready=false;
el('quickTaskGroup').replaceChildren(...taskCategories.map(name=>new Option(name,name)));
el('quickTaskGroup').value='その他';
try {const saved=localStorage.getItem('dashboard.task-category');if(taskCategories.includes(saved))el('quickTaskGroup').value=saved;}catch{/* 保存できない環境でも追加は使える。 */}
el('quickTaskGroup').onchange=()=>{try{localStorage.setItem('dashboard.task-category',el('quickTaskGroup').value);}catch{/* 好みの保存だけを省略する。 */}};
function controls(){
  for(const id of ['quickTaskTitle','quickTaskGroup','quickTaskDue'])el(id).disabled=submitting||!!pending;
  el('quickTaskAdd').disabled=submitting||!ready;
  el('quickTaskAdd').textContent=submitting?'保存・照合中…':pending?'登録結果を再確認':'＋ 追加';
}
function resume(input){
  if(submitting||pending)return;
  pending=input;el('quickTaskTitle').value=input.title;el('quickTaskGroup').value=input.group;el('quickTaskDue').value=input.due||'';
  el('quickTaskStatus').textContent='送信済みの入力を復元しました。同じ内容で登録結果を再確認できます。';controls();
}
async function loadConnection(){
  try{
    const response=await sessionFetch('/api/life');const data=await response.json();if(!response.ok)throw Error('接続状態を取得できません');
    ready=data.connection.state==='connected'&&data.config.issuePrimary;
    if(!ready)el('quickTaskStatus').textContent='追加するには、下のlife連携設定で専用接続と保存先を確認してください。';
    const container=el('quickTaskPending');container.replaceChildren();
    for(const input of data.quickPending?.items||[]){const button=document.createElement('button');button.type='button';button.className='text-button';button.textContent='未確認の登録を再開：'+input.title;button.onclick=()=>resume(input);container.append(button);}
    if(data.quickPending?.count>10){const note=document.createElement('p');note.textContent='未確認の登録が残っています。表示中の10件を照合すると続きが表示されます。';container.append(note);}
  }catch(error){el('quickTaskStatus').textContent=error.message;}controls();
}
el('quickTaskForm').onsubmit=async event=>{
  event.preventDefault();if(submitting||!ready)return;
  const input=pending||{id:crypto.randomUUID(),title:el('quickTaskTitle').value.trim(),group:el('quickTaskGroup').value,due:el('quickTaskDue').value||null};
  if(!input.title)return;
  pending=input;submitting=true;controls();el('quickTaskStatus').textContent='lifeへの登録と期限・案件を照合しています…';
  try{
    const response=await sessionFetch('/api/life',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'quick-add',...input})});
    const result=await response.json();
    if(!response.ok){if([400,401,403,409].includes(response.status))pending=null;throw Error(result.error||'登録結果を確認できません');}
    el('quickTaskStatus').textContent=result.message;
    if(result.phase==='confirmed'){
      pending=null;el('quickTaskTitle').value='';el('quickTaskDue').value='';
      document.dispatchEvent(new CustomEvent('dashboard:quick-created',{detail:result.itemId}));
    }else if(result.phase==='duplicate-review')pending=null;
  }catch(error){el('quickTaskStatus').textContent=error.message+'。通信結果が不明な場合は同じ内容で再確認してください。';}
  finally{submitting=false;controls();await loadConnection();}
};
await loadConnection();
document.addEventListener('dashboard:life-config',loadConnection);
