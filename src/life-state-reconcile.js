import {lifeTaskApi,completedStatusIds} from './life-task-sync.js';
import {projectSettings} from './github.js';
import {synchronize} from './sync.js';
import {taskStorage} from './catalog.js';

const maximumItemsPerRun = 5;
const isConsistent = (config, snapshot) => snapshot.issue?.state === (config.completed_options.includes(snapshot.status) ? 'CLOSED' : 'OPEN');

// 前回と片側だけが変わった場合に限り同期する。初回不一致・両側変更は本人確認へ回す。
export async function reconcileLifeStates(storage, config, inventory, request) {
  const items=inventory.filter(item=>!item.isArchived&&item.content?.__typename==='Issue'&&/^https:\/\/github\.com\/Shiraki-Kaito\/life\/issues\/[1-9]\d*$/.test(item.content.url||''));
  if(!items.length)return {checked:0,attention:0,remaining:0};
  const settings=await projectSettings(config,request);
  config={...config,completed_options:completedStatusIds(config,settings.options)};
  const cursorKey=`life:state-cursor:${config.project}`;
  const offset=(await storage.get(cursorKey)||0)%items.length;
  const batch=items.slice(offset,offset+maximumItemsPerRun);
  let attention=0;
  for(const item of batch){
    const taskConfig={...config,item:item.id}, api=lifeTaskApi(taskConfig,request,storage);
    const adapter=taskStorage(storage,taskConfig), key=`life:state-baseline:${config.project}:${item.id}`;
    try{
      if((await adapter.get())?.pending){attention++;continue;}
      const current=await api.read(), previous=await storage.get(key);
      if(isConsistent(config,current)){await storage.put(key,current);continue;}
      if(!previous||previous.issue?.id!==current.issue?.id){attention++;continue;}
      const projectChanged=previous.status!==current.status;
      const issueChanged=previous.issue.state!==current.issue.state;
      if(projectChanged===issueChanged){attention++;continue;}
      if(issueChanged){
        const desired=current.issue.state==='CLOSED'?config.completed_options[0]:previous.status && !config.completed_options.includes(previous.status)?previous.status:current.options?.find(option=>!config.completed_options.includes(option.id))?.id;
        if(!desired){attention++;continue;}
        await adapter.put('sync',{remote:current,pending:null});
        const result=await synchronize('edit',{field:'status',value:desired,base:current},taskConfig,api,adapter);
        if(result.pending||result.error){attention++;continue;}
      }else{
        const pending={id:crypto.randomUUID(),field:'status',value:current.status,base:current};
        await adapter.put('sync',{remote:current,pending,phase:'未同期'});
        const result=await synchronize('retry',{id:pending.id},taskConfig,api,adapter);
        if(result.pending||result.error){attention++;continue;}
      }
      const verified=await api.read();
      if(isConsistent(config,verified))await storage.put(key,verified);else attention++;
    }catch{attention++;}
  }
  await storage.put(cursorKey,(offset+batch.length)%items.length);
  return {checked:batch.length,attention,remaining:Math.max(0,items.length-offset-batch.length)};
}
