import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { healthCategory, healthCounts } from "../src/health-summary.js";
import { kitView } from "../src/kit-ingest.js";
import { registrationBody } from "../src/task-registration.js";
import { historicalKitItem, isKitRegistration } from "../src/kit-registration-history.js";

test("取得障害と範囲制限・保留・試験を分け、未同期と遅延を隠さない", () => {
  const sources = [{state:"error", service:"mail"}, {state:"limited"},
    {state:"disconnected",service:"slack"}, {state:"ok"}, {state:"error",test:true}];
  assert.deepEqual(healthCounts(sources,[{}],[{delayed:true}]),
    {action:3,coverage:1,deferred:1,normal:1,test:1});
  assert.equal(healthCategory({state:"error",service:"slack"}),"action");
  assert.equal(healthCategory({state:"disconnected",service:"mail"}),"action");
});

test("取得範囲外のKIT台帳を残し、メール台帳と分離し、表示で書き込みをしない", async () => {
  const candidate={id:"a".repeat(64),kind:"kit",title:"架空講義：課題",evidence:"未提出",
    deadlineAt:"2026-12-15T23:59:00+09:00",sourceUrl:"https://navi.mars.kanazawa-it.ac.jp/portal/student"};
  const record={candidateId:candidate.id,title:candidate.title,body:registrationBody(candidate,"op"),phase:"confirmed",lastCheckedAt:123};
  assert.equal(isKitRegistration(record),true);
  assert.equal(historicalKitItem(record).deadline,candidate.deadlineAt);
  const data=new Map([["automation:config",{project:"p"}],
    ["automation:registration:p:"+candidate.id,record],
    ["automation:registration:p:"+"b".repeat(64),{...record,candidateId:"b".repeat(64),body:"メール本文"}]]);
  const storage={get:async k=>structuredClone(data.get(k)),list:async({prefix,limit})=>new Map([...data].filter(([k])=>k.startsWith(prefix)).slice(0,limit))};
  const view=await kitView({},storage);
  assert.equal(view.preview.registered.length,1);
  assert.equal(view.preview.registered[0].outsideScope,true);
  assert.equal(view.preview.candidates.length,0);
  record.phase="unknown";
  assert.equal((await kitView({},storage)).preview.recovery.length,1);
});

// 小さなDOM代替で画面描画を実行する。通信や実データ変更なしで未定義変数・候補消失を検出する。
class Element {
  constructor(tag){this.tagName=tag;this.children=[];this.dataset={};this.handlers={};this.value="";this.text="";}
  append(...nodes){this.children.push(...nodes);for(const node of nodes)node.parentElement=this;}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  set textContent(value){this.text=String(value);this.children=[];}
  get textContent(){return this.text+this.children.map(n=>n.textContent).join("");}
  get firstChild(){return this.children[0];}
  get firstElementChild(){return this.children[0];}
  setAttribute(){}
  addEventListener(name,callback){this.handlers[name]=callback;}
  querySelectorAll(selector){if(selector===":scope > article")return this.children.filter(n=>n.tagName==="article");throw Error(selector);}
}
test("タスク設定を描画すると接続・選択済み4アカウント・判断4分類を保持し検索できる",()=>{
  const nodes=new Map();
  const document={getElementById(id){if(!nodes.has(id)){const n=new Element("div");n.parentElement=new Element("fieldset");nodes.set(id,n);}return nodes.get(id);},
    createElement:tag=>new Element(tag),createTextNode:txt=>{const n=new Element("text");n.textContent=txt;return n;}};
  const source=readFileSync(new URL("../public/task-automation-ui.js",import.meta.url),"utf8").replace(/^import .*;\r?\n/gm,"");
  const context=vm.createContext({document,console,URL,Date});
  vm.runInContext(source+"\nthis.renderUI=render;",context);
  const candidate={title:"架空",reason:"確認",version:"v",id:"a",phase:"review"};
  context.renderUI({config:{reporter:"本人",accountIds:["a"],sourceIds:[],enabled:true},projects:[],
    accounts:["a","b","c","d"].map(id=>({id,label:id})),sources:[],connection:{state:"connected",lastRefreshAt:100,refreshCount:2},
    savedReviews:{accept:1,ignore:1},run:{candidates:[candidate,{...candidate,title:"除外",phase:"excluded"},
      {...candidate,title:"登録",phase:"confirmed",itemId:"item"},{...candidate,title:"保存",phase:"approved",humanConfirmed:true}]}});
  assert.match(nodes.get("automationConnection").textContent,/接続済み/);
  assert.equal(nodes.get("automationAccounts").children.length,4);
  assert.equal(nodes.get("automationAccounts").children[0].children[0].children[0].checked,true);
  const container=nodes.get("automationResults").children.find(node=>node.className==="automation-candidates");
  const groups=container.children.slice(2);
  assert.deepEqual(groups.map(g=>g.querySelectorAll(":scope > article").length),[1,1,1,1]);
  const search=container.children[0];search.value="除外";search.handlers.input();
  assert.deepEqual(groups.map(g=>g.hidden),[true,true,true,false]);
  search.value="";search.handlers.input();assert.equal(groups.every(g=>!g.hidden),true);
});
