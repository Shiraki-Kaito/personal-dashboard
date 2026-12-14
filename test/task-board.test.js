import test from 'node:test';
import assert from 'node:assert/strict';
import {taskBoard,normalizeTaskBoard} from '../src/task-board.js';
import {taskPresentation,quickStatusOptions} from '../public/task-presentation.js';
const options=[{id:'todo',name:'Todo'},{id:'doing',name:'In Progress'},{id:'done',name:'Done'}];
const item=(id,due=null,status='todo')=>({id,title:id,due,status,fieldsComplete:true,accessible:true,editable:true});
test('今やるは本人選択と当日期限を対象とし、待ち・あとで・完了を分離する',()=>{
 const items=[item('today','2026-12-10'),item('past','2026-12-09'),item('later','2026-12-09'),item('waiting','2026-12-10'),item('done','2026-12-09','done'),item('chosen'),item('plain')];
 const board={records:[{id:'later',lane:'later'},{id:'waiting',lane:'waiting'},{id:'chosen',lane:'active',focus:true,group:'研究'}]};
 const rows=taskPresentation(items,board,options,undefined,Date.parse('2026-12-09T15:00:00Z'));
 assert.deepEqual(rows.filter(r=>r.focused).map(r=>r.item.id),['past','today','chosen']);
 assert.equal(rows.find(r=>r.item.id==='done').lane,'done');
 assert.equal(rows.find(r=>r.item.id==='chosen').group,'研究');
});
test('状態不明や未同期を隠さず、曖昧な状態名でワンボタン更新しない',()=>{
 const row=taskPresentation([{...item('x'),fieldsComplete:false,pending:true}],null,options)[0];assert.equal(row.attention,true);
 assert.equal(quickStatusOptions([...options,{id:'other',name:'In progress'}]).some(o=>o.label==='着手'),false);
});
test('表示分類は対象検証・保存版照合を通り、GitHubの状態を変更しない',async()=>{
 const values=new Map([['catalog:p',{items:[item('a')]}]]);
 const storage={get:async k=>structuredClone(values.get(k)),put:async(k,v)=>values.set(k,structuredClone(v))};storage.transaction=fn=>fn(storage);
 const input={revision:'',record:{id:'a',group:'学校',lane:'waiting',focus:false}};
 const saved=await taskBoard(storage,'p',input);assert.deepEqual(await taskBoard(storage,'p'),saved);
 await assert.rejects(taskBoard(storage,'p',input),/変更/);
 await assert.rejects(taskBoard(storage,'p',{revision:saved.revision,record:{...input.record,id:'missing'}}),/見つかりません/);
 assert.equal(values.get('catalog:p').items[0].status,'todo');
 assert.throws(()=>normalizeTaskBoard({...saved,records:[{...input.record,group:'x'.repeat(81)}]}));
 assert.throws(()=>normalizeTaskBoard({...saved,records:[input.record,input.record]}));
 assert.throws(()=>normalizeTaskBoard({...saved,records:[null]}),/分類/);
});
