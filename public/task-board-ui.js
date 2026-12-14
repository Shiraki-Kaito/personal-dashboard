import {taskPresentation,focusLimit,quickStatusOptions} from './task-presentation.js';
import {taskCategoryOptions} from './task-categories.js';
const node=(tag,className,text)=>{const el=document.createElement(tag);el.className=className;if(text!==undefined)el.textContent=text;return el;};
// カードの描画だけを担当する。状態変更は既存の同期処理へ委譲する。
export function renderTaskBoard(container,items,{board,options,completedOptions,view,onOpen,onStatus,onDue,onGroup,disabled=false}) {
  // 保存・取得後の再描画でも、利用者が開いた区画と閲覧位置を維持する。
  const sameView=container.boardView===view;
  const expandedSections=new Set(sameView ? Array.from(container.children).filter(el=>el.open).map(el=>el.boardSection) : []);
  const scrollPositions=[];
  for(let parent=container;parent;parent=parent.parentElement)scrollPositions.push([parent,parent.scrollTop,parent.scrollLeft]);
  container.boardView=view;
  const rows=taskPresentation(items,board,options,completedOptions);
  if(view!=='focus'){
    const positions=new Map(items.map((item,index)=>[item.id,index]));
    rows.sort((a,b)=>positions.get(a.item.id)-positions.get(b.item.id));
  }
  const card=entry=>{
    const {item,facts}=entry;
    const wrapper=node('article','task-card'+(entry.urgent&&!facts.done?' task-urgent':''));
    const open=node('button','task-card-open');open.type='button';open.disabled=!item.editable||disabled;
    const meta=node('span','task-meta');
    if(entry.urgency)meta.append(node('span',entry.urgency==='今日まで'?'due-today':'due-late',entry.urgency));
    meta.append(node('span','task-project',entry.group),node('span','task-state',facts.label));
    if(!item.editable || !onGroup || !onDue)meta.append(node('span','task-date',facts.due||'期限なし'));
    open.append(node('span','task-title',item.title),meta);
    open.onclick=()=>onOpen(item.id);wrapper.append(open);
    if(entry.attention)wrapper.append(node('span','task-warning',item.pending?'未同期・詳細で照合':'状態・期限未確認'));
    if(item.editable && onGroup && onDue){
      const fields=node('div','task-inline-fields');
      const categoryLabel=node('label','','案件'), category=node('select','');
      for(const name of taskCategoryOptions(entry.group==='未分類'?'':entry.group)){const option=node('option','',name||'未分類');option.value=name;category.append(option);}
      category.value=entry.group==='未分類'?'':entry.group;category.disabled=disabled;category.setAttribute('aria-label',item.title+'の案件');category.onchange=()=>onGroup(item.id,category.value);categoryLabel.append(category);
      const dueLabel=node('label','','期限'), due=node('input','');due.type='date';due.value=item.due||'';due.min='2000-01-01';due.max='2099-12-31';due.disabled=disabled||item.pending||!item.fieldsComplete;due.setAttribute('aria-label',item.title+'の期限');due.onchange=()=>onDue(item.id,due.value||null);dueLabel.append(due);
      fields.append(categoryLabel,dueLabel);wrapper.append(fields);
    }
    if(item.editable&&!facts.done&&!item.pending&&item.fieldsComplete){
      const actions=node('div','task-card-actions');
      for(const option of quickStatusOptions(options,completedOptions)){
        if(option.id===item.status)continue;
        const button=node('button','text-button',option.label);button.type='button';button.disabled=disabled;
        button.setAttribute('aria-label',item.title+'を'+option.label);button.onclick=()=>onStatus(item.id,option.id);actions.append(button);
      }
      wrapper.append(actions);
    }
    return wrapper;
  };
  container.replaceChildren();
  const section=(label,entries,expanded=true)=>{
    const block=node(expanded?'section':'details','task-board-section');
    block.boardSection=label;
    if(!expanded)block.open=expandedSections.has(label);
    block.append(node(expanded?'h3':'summary','',label+' '+entries.length+'件'));
    const list=node('div','task-card-grid');list.append(...entries.map(card));block.append(list);container.append(block);
  };
  if(view==='focus'){
    const attention=rows.filter(e=>e.attention);
    if(attention.length)section('同期・取得の確認',attention);
    const selected=rows.filter(e=>e.focused&&!e.attention);
    section('今やる',selected.slice(0,focusLimit));
    if(!selected.length)container.append(node('p','task-empty','期限が今日までのタスク、または自分で「今やる」に選んだタスクはありません。'));
    if(selected.length>focusLimit)section('今やる・残り',selected.slice(focusLimit),false);
    for(const [lane,label] of [['active','ほかの未完了'],['waiting','相手の返事待ち'],['later','あとで'],['done','完了']]){
      const entries=rows.filter(e=>e.lane===lane&&!e.attention&&!e.focused&&!e.item.archived&&e.item.accessible);
      if(entries.length)section(label,entries,false);
    }
    const hidden=rows.filter(e=>e.item.archived||!e.item.accessible);
    if(hidden.length)container.append(node('p','task-empty','アーカイブ・取得不可の項目は「すべて」で確認できます。'));
  }else if(view==='groups'){
    for(const group of [...new Set(rows.map(e=>e.group))])section(group,rows.filter(e=>e.group===group),false);
  }else section('すべて',rows);
  if(sameView)for(const [element,top,left] of scrollPositions){element.scrollTop=top;element.scrollLeft=left;}
}
