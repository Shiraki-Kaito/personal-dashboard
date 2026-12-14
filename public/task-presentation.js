import {taskFacts} from './task-filters.js';
export const focusLimit = 5;
export function taskPresentation(items, board, options=[], completedOptions, now=Date.now()) {
  const today=new Date(now+9*3600000).toISOString().slice(0,10);
  const saved=new Map((board?.records||[]).map(record=>[record.id,record]));
  return items.map(item=>{
    const plan=saved.get(item.id)||{group:'未分類',lane:'active',focus:false};
    const facts=taskFacts(item,options,completedOptions);
    const attention=!!item.pending || !item.fieldsComplete;
    const lane=facts.done?'done':plan.lane;
    const urgent=!!facts.due && facts.due<=today;
    const urgency = facts.done || !facts.due ? "" : facts.due < today ? "期限超過" : facts.due === today ? "今日まで" : "";
    return {item,facts,urgency,...plan,group:plan.group||'未分類',lane,attention,urgent,
      focused:!facts.done && !item.archived && item.accessible && lane==='active' && (plan.focus||urgent),
      rank:attention?0:urgent?1:plan.focus?2:3};
  }).sort((a,b)=>a.rank-b.rank||(a.facts.due||'9999').localeCompare(b.facts.due||'9999')||a.item.title.localeCompare(b.item.title,'ja'));
}
export function quickStatusOptions(options, completedOptions) {
  const doing=options.filter(option=>['In Progress','In progress','進行中','対応中','着手'].includes(option.name));
  const done=options.filter(option=>(completedOptions||options.filter(o=>['Done','完了'].includes(o.name)).map(o=>o.id)).includes(option.id));
  return [...(doing.length===1?[{...doing[0],label:'着手'}]:[]),...(done.length===1?[{...done[0],label:'完了'}]:[])];
}
