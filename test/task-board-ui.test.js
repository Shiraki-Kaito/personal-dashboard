import test from 'node:test';
import assert from 'node:assert/strict';
import {renderTaskBoard} from '../public/task-board-ui.js';
class Element {
  constructor(tag){this.tag=tag;this.children=[];this.attributes={};}
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;}
  setAttribute(name,value){this.attributes[name]=value;}
}
const flatten=element=>[element,...element.children.flatMap(flatten)];
const item=(id,due)=>({id,title:id,due,status:'todo',fieldsComplete:true,accessible:true,editable:true});
test('保存中と保存後の描画でも区画の開閉と親のスクロール位置を維持する',()=>{
 const previous=globalThis.document;globalThis.document={createElement:tag=>new Element(tag)};
 try{
  const root=new Element('div'),parent={scrollTop:800,scrollLeft:0};root.parentElement=parent;
  const render=(disabled=false,view='focus')=>renderTaskBoard(root,[item('a',null),item('b',null)],{view,disabled,options:[],onOpen:()=>{},onStatus:()=>{}});
  render();root.children.find(el=>el.tag==='details').open=true;
  const replace=root.replaceChildren.bind(root);root.replaceChildren=(...children)=>{replace(...children);parent.scrollTop=0;};
  render(true);assert.equal(root.children.find(el=>el.tag==='details').open,true);assert.equal(parent.scrollTop,800);
  render();assert.equal(root.children.find(el=>el.tag==='details').open,true);assert.equal(parent.scrollTop,800);
  root.children.find(el=>el.tag==='details').open=false;render();assert.equal(root.children.find(el=>el.tag==='details').open,false);
  render(false,'groups');assert.equal(root.children.find(el=>el.tag==='details').open,false);
 }finally{globalThis.document=previous;}
});
test('全件では指定の並び順を維持し、カードから詳細・既存同期へ操作を渡す',()=>{
 const previous=globalThis.document;
 globalThis.document={createElement:tag=>new Element(tag)};
 try{
  const root=new Element('div');let opened,changed;
  renderTaskBoard(root,[item('later','2099-01-01'),item('earlier','2000-01-01')],{view:'all',options:[{id:'todo',name:'Todo'},{id:'done',name:'Done'}],onOpen:id=>opened=id,onStatus:(...args)=>changed=args});
  const nodes=flatten(root);assert.deepEqual(nodes.filter(n=>n.className==='task-title').map(n=>n.textContent),['later','earlier']);
  nodes.find(n=>n.className==='task-card-open').onclick();assert.equal(opened,'later');
  nodes.find(n=>n.attributes['aria-label']==='laterを完了').onclick();assert.deepEqual(changed,['later','done']);
 }finally{globalThis.document=previous;}
});
test('今やるの常時表示は5件までで、残りも開いて確認できる',()=>{
 const previous=globalThis.document;
 globalThis.document={createElement:tag=>new Element(tag)};
 try{
  const root=new Element('div');
  renderTaskBoard(root,Array.from({length:7},(_,i)=>item('task'+i,'2000-01-01')),{view:'focus',options:[],onOpen:()=>{},onStatus:()=>{}});
  assert.equal(flatten(root.children.find(n=>n.tag==='section')).filter(n=>n.tag==='article').length,5);
  assert.equal(flatten(root.children.find(n=>n.tag==='details')).filter(n=>n.tag==='article').length,2);
 }finally{globalThis.document=previous;}
});
test('案件と期限はカード内で変更でき、独自案件を維持し未同期の期限は編集不可',()=>{
 const previous=globalThis.document;globalThis.document={createElement:tag=>new Element(tag)};
 try{
  const root=new Element('div');let group,due;
  renderTaskBoard(root,[item('a',null),{...item('b',null),pending:true}],{view:'all',board:{records:[{id:'a',group:'専門実験A',lane:'active',focus:false}]},options:[],onOpen:()=>{throw Error('dialog must stay closed');},onStatus:()=>{},onGroup:(...args)=>group=args,onDue:(...args)=>due=args});
  const nodes=flatten(root),select=nodes.find(node=>node.attributes['aria-label']==='aの案件');
  assert.ok(select.children.some(option=>option.textContent==='専門実験A'));assert.ok(select.children.some(option=>option.textContent==='就活'));
  select.value='学校';select.onchange();assert.deepEqual(group,['a','学校']);
  const input=nodes.find(node=>node.attributes['aria-label']==='aの期限');input.value='2027-01-05';input.onchange();assert.deepEqual(due,['a','2027-01-05']);
  assert.equal(nodes.find(node=>node.attributes['aria-label']==='bの期限').disabled,true);
 }finally{globalThis.document=previous;}
});


import {taskPresentation} from "../public/task-presentation.js";
test("期限ラベルは日本時間で日付を切り替え、完了済みと未取得には付けない",()=>{
 const rows=taskPresentation([item("today","2026-12-15"),item("late","2026-12-14"),{...item("done","2026-12-10"),status:"done"},{...item("unknown","2026-12-10"),fieldsComplete:false}],{},[],["done"],Date.parse("2026-12-14T15:00:00Z"));
 assert.deepEqual(Object.fromEntries(rows.map(r=>[r.item.id,r.urgency])),{today:"今日まで",late:"期限超過",done:"",unknown:""});
});
