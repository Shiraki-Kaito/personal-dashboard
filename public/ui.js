import {renderTaskBoard} from './task-board-ui.js';
import {taskCategoryOptions} from './task-categories.js';
// 設定の表示切替だけを担当し、入力値・接続状態は変更しない。
const settingsTabs = [...document.querySelectorAll("[data-settings-page]")];
function selectSettingsPage(key) {
  for (const tab of settingsTabs) {
    const selected = tab.dataset.settingsPage === key;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    document.getElementById(tab.getAttribute("aria-controls")).hidden = !selected;
  }
  document.querySelector("#settingsDialog .settings-pages").scrollTop = 0;
  if (key === "automation") document.getElementById("automationSettings").open = true;
}
document.addEventListener("dashboard:settings-page", event => {
  if (settingsTabs.some(tab => tab.dataset.settingsPage === event.detail)) selectSettingsPage(event.detail);
});
settingsTabs.forEach((tab, index) => {
  tab.addEventListener("click", () => selectSettingsPage(tab.dataset.settingsPage));
  tab.addEventListener("keydown", event => {
    let next;
    if (["ArrowRight", "ArrowDown"].includes(event.key)) next = (index + 1) % settingsTabs.length;
    if (["ArrowLeft", "ArrowUp"].includes(event.key)) next = (index - 1 + settingsTabs.length) % settingsTabs.length;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = settingsTabs.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    selectSettingsPage(settingsTabs[next].dataset.settingsPage);
    settingsTabs[next].focus();
  });
});
document.getElementById("automationSettings").addEventListener("toggle", () => {
  if (document.getElementById("automationSettings").open && document.getElementById("settings-page-automation").hidden)
    selectSettingsPage("automation");
});

import { sessionFetch as fetch } from "./session-connection.js";
import { confirmDiscard } from "./confirm.js";
import { TaskDrafts } from "./task-drafts.js";
import { filterTasks, taskFacts } from "./task-filters.js";
const drafts = new TaskDrafts();
const el = (id) => document.getElementById(id);
const pollMs = 60000,
  staleMs = 2 * pollMs;
let state = null,
  catalogState = null,
  busy = false,
  catalogBusy = false,
  requestError = null,
  catalogError = null,
  dirty = false,
  planDirty = false,
  planRevision = "",
  projectId = null,
  itemId = null;
const time = (value) =>
  value ? new Date(value).toLocaleString("ja-JP") : "なし";
el("logout").onsubmit = async (event) => {
  event.preventDefault();
  const button = el("logout").querySelector("button");
  if (button.disabled) return;
  button.disabled = true;
  try {
    const response = await fetch("/auth/logout", { method: "POST" });
    if (!response.ok) throw Error("ログアウトに失敗しました");
    location.replace("/");
  } catch (error) {
    el("error").textContent = error.message;
    button.disabled = false;
  }
};
function controls() {
  const working = busy || catalogBusy;
  el("project").disabled = working;
  el("refreshList").disabled = working;
  for (const id of ["saveStatus", "saveDue", "due", "status"])
    el(id).disabled = working || !state?.remote || !!state.pending;
  el("saveStatus").disabled ||= !drafts.entries.has("status");
  el("saveDue").disabled ||= !drafts.entries.has("due");
  for (const id of ["retry", "discard"])
    el(id).disabled = working || !state?.pending;
  el("refresh").disabled = working || !itemId;
  document.dispatchEvent(
    new CustomEvent("dashboard:busy", {
      detail: { service: "github", busy: working },
    }),
  );
}
function age() {
  el("age").textContent =
    state?.lastSuccess &&
    (state.error || Date.now() - Date.parse(state.lastSuccess) > staleMs)
      ? "保存済みの情報"
      : "";
}
function connection() {
  const failed = !!(
    state?.error ||
    catalogState?.error ||
    requestError ||
    catalogError
  );
  el("githubDot").dataset.state = failed ? "error" : catalogState ? "ok" : "";
  el("githubConnection").textContent = failed
    ? "GitHub 取得失敗"
    : catalogState
      ? "GitHub 接続済み"
      : "GitHub 確認中";
}
function renderRows() {
  if (!catalogState) return;
  const query = el("taskSearch").value.trim().toLocaleLowerCase();
  const options = catalogState.options || [];
  const items = filterTasks(catalogState.items, {
    query,
    scope: el("taskScope").value,
    status: el("taskStatusFilter").value,
    sort: el("taskSort").value,
    options,
    completedOptions: catalogState.completedOptions,
  });
  const filtered =
    query || el("taskScope").value !== "all" || el("taskStatusFilter").value;
  const unknown = catalogState.items.filter(
    (item) => !item.archived && !item.fieldsComplete,
  ).length;
  el("taskFilterSummary").textContent =
    `${items.length} / ${catalogState.items.length}件表示` +
    (unknown ? ` ／ 状態・期限未確認 ${unknown}件（すべてで確認）` : "") +
    (itemId && !items.some((item) => item.id === itemId)
      ? " ／ 選択中の詳細は表示条件の対象外です"
      : "");
  renderTaskBoard(el("tasks"), items, {
    board:catalogState.presentation,options,completedOptions:catalogState.completedOptions,
    view:el("taskView").value,onOpen:chooseTask,onStatus:quickTaskStatus,onDue:(id,value)=>quickTaskEdit(id,'due',value),onGroup:quickTaskGroup,disabled:busy||catalogBusy,
  });
}
function render(s) {
  state = s;
  dirty = drafts.dirty;
  el("phase").textContent = s.phase + (dirty ? " ／ 入力中・未反映" : "");
  el("error").textContent =
    (s.error || "") + (s.retryAt ? " ／ 再取得可能 " + time(s.retryAt) : "");
  el("times").textContent =
    "最終試行 " +
    time(s.lastAttempt) +
    " ／ 最終取得成功 " +
    time(s.lastSuccess);
  el("source").href = s.projectUrl;
  el("count").textContent = s.remote
    ? "選択したタスク1件 ／ Project全体 " + s.remote.total + "件"
    : "詳細は未取得です";
  el("title").textContent = s.remote?.title || "取得できませんでした";
  el("title").title = el("title").textContent;
  el("status").replaceChildren(
    new Option("未設定", ""),
    ...s.options.map((o) => new Option(o.name, o.id)),
  );
  const selectedStatus = drafts.value("status", s.remote);
  if (
    selectedStatus &&
    !s.options.some((option) => option.id === selectedStatus)
  ) {
    const missing = new Option(
      "選択肢が削除・変更されています",
      selectedStatus,
    );
    missing.disabled = true;
    el("status").append(missing);
  }
  el("status").value = drafts.value("status", s.remote) || "";
  el("due").value = drafts.value("due", s.remote) || "";
  el("changes").hidden = !s.pending;
  if (s.pending) {
    const { field, value, base } = s.pending;
    const display = (v) =>
      field === "status"
        ? s.options.find((o) => o.id === v)?.name ||
          (v ? "現在の選択肢にない状態" : "未設定")
        : v || "未設定";
    el("change").textContent =
      (field === "status" ? "状態" : "期限") +
      "　編集時 " +
      display(base[field]) +
      " → 希望 " +
      display(value) +
      " ／ GitHub " +
      display(s.remote?.[field]);
  }
  const item = catalogState?.items.find((item) => item.id === itemId);
  if (item) {
    item.pending = !!s.pending;
    if (s.remote)
      Object.assign(item, {
        status: s.remote.status,
        due: s.remote.due,
        fieldsComplete: true,
      });
  }
  if (catalogState && document.body.dataset.view !== "home")
    el("metricPending").textContent =
      "未同期 " +
      catalogState.items.filter((item) => item.pending).length +
      "件";
  renderRows();
  age();
  connection();
  controls();
}
async function call(action, body = {}) {
  if (busy || catalogBusy || !itemId) return;
  const submitted =
    action === "edit"
      ? body
      : ["retry", "refresh"].includes(action)
        ? state?.pending
        : null;
  busy = true;
  controls();
  try {
    const response = await fetch(
      "/api/" +
        action +
        (action === "state"
          ? "?" + new URLSearchParams({ projectId, itemId })
          : ""),
      action === "state"
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...body, projectId, itemId }),
          },
    );

    const result = await response.json();
    if (!response.ok) throw Error(result.error || "再取得してください");
    requestError = null;
    drafts.receive(result, submitted);
    const listed=catalogState?.items.find(item=>item.id===itemId);
    if(listed){
      listed.pending=!!result.pending;
      if(result.remote)Object.assign(listed,{status:result.remote.status,due:result.remote.due,fieldsComplete:true});
    }
    render(result);
  } catch (error) {
    requestError = error.message;
    connection();
    el("error").textContent = "通信・操作失敗（結果未確認） " + error.message;
    el("phase").textContent = "再取得が必要です";
  } finally {
    busy = false;
    controls();
    renderRows();
  }
}
el("refresh").onclick = async () => {
  if (
    !dirty ||
    (await confirmDiscard("入力中の変更を破棄し、GitHubから再取得します。"))
  ) {
    drafts.clear();
    call("refresh");
  }
};
for (const [id, field] of [
  ["saveStatus", "status"],
  ["saveDue", "due"],
]) {
  el(field).oninput = () => {
    drafts.edit(field, el(field).value || null, state.remote);
    dirty = drafts.dirty;
    el("phase").textContent = dirty ? "入力中・未反映" : state.phase;
    controls();
    renderRows();
  };
  el(id).onclick = () => {
    const input = drafts.submission(field);
    if (input) call("edit", input);
  };
}
el("retry").onclick = () => call("retry", { id: state.pending.id });
el("discard").onclick = async () => {
  if (
    await confirmDiscard(
      "未同期のローカル変更を破棄し、GitHubの値を取得します。",
    )
  ) {
    drafts.clear();
    call("discard", { id: state.pending.id });
  }
};

function fillTaskPresentation() {
  planDirty=false;
  planRevision=catalogState?.presentation?.revision || "";
  const plan=catalogState?.presentation?.records.find(record=>record.id===itemId);
  el('taskGroup').replaceChildren(...taskCategoryOptions(plan?.group||'').map(name=>new Option(name||'未分類',name)));
  el("taskGroup").value=plan?.group||"";
  el("taskLane").value=plan?.lane||"active";
  el("taskFocus").checked=plan?.focus||false;
  el("taskPlanStatus").textContent="";
}
async function quickTaskStatus(id,value) {
  return quickTaskEdit(id,'status',value);
}
async function taskApi(action,input){
  const response=await fetch('/api/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({projectId,...input})});
  const result=await response.json();if(!response.ok)throw Error(result.error||'保存できませんでした');return result;
}
async function quickTaskEdit(id,field,value){
  if(busy||catalogBusy)return;
  if(dirty||planDirty){el('taskInlineStatus').textContent='詳細で入力中の変更を保存してから操作してください。';return;}
  const visible=catalogState.items.find(item=>item.id===id);if(!visible)return;
  busy=true;controls();renderRows();el('taskInlineStatus').textContent='GitHubの最新状態を確認して保存しています…';
  try{
    const fresh=await taskApi('refresh',{itemId:id});
    if(fresh.error||fresh.pending||!fresh.remote)throw Error('未同期または取得失敗です。詳細から照合してください');
    if(fresh.remote.status!==visible.status||fresh.remote.due!==visible.due||JSON.stringify(fresh.remote.issue||null)!==JSON.stringify(visible.issue||null))throw Error('GitHub側で変更されています。更新された一覧を確認してから操作してください');
    const result=await taskApi('edit',{itemId:id,field,value,base:fresh.remote});
    el('taskInlineStatus').textContent=result.pending||result.error?'まだ保存確認ができていません。詳細から再試行・照合できます。':'保存を確認しました';
    if(itemId===id)render(result);
  }catch(error){el('taskInlineStatus').textContent=error.message;}
  finally{busy=false;controls();await loadCatalog(true);}
}
async function quickTaskGroup(id,group){
  if(busy||catalogBusy)return;
  if(planDirty){el('taskInlineStatus').textContent='詳細で入力中の分類を保存してから操作してください。';return;}
  const board=catalogState.presentation,previous=board.records.find(record=>record.id===id)||{id,focus:false,lane:'active'};
  busy=true;controls();renderRows();el('taskInlineStatus').textContent='案件を保存しています…';
  try{catalogState=await taskApi('catalog',{presentation:{revision:board.revision,record:{...previous,group}}});el('taskInlineStatus').textContent='案件を保存しました';if(itemId===id)fillTaskPresentation();}
  catch(error){el('taskInlineStatus').textContent=error.message;}
  finally{busy=false;controls();renderRows();}
}
for(const id of ["taskGroup","taskLane","taskFocus"])el(id).oninput=()=>{planDirty=true;};
el("taskPlanSave").onclick=async()=>{
  if(busy||catalogBusy||!itemId)return;
  busy=true;controls();el("taskPlanSave").disabled=true;
  try{
    const response=await fetch("/api/catalog",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({projectId,presentation:{revision:planRevision,record:{id:itemId,group:el("taskGroup").value,lane:el("taskLane").value,focus:el("taskFocus").checked}}})});
    const result=await response.json();if(!response.ok)throw Error(result.error||"分類を保存できませんでした");
    catalogState=result;planDirty=false;planRevision=result.presentation.revision;el("taskPlanStatus").textContent="表示分類を保存しました";
  }catch(error){el("taskPlanStatus").textContent=error.message;}
  finally{busy=false;el("taskPlanSave").disabled=false;controls();renderRows();}
};
async function closeTaskDialog(){
  if(busy||catalogBusy)return;
  if((dirty||planDirty)&&!(await confirmDiscard("保存していない入力を破棄して閉じます。")))return;
  drafts.clear();dirty=false;planDirty=false;el("taskDialog").close();
}
el("taskClose").onclick=closeTaskDialog;
el("taskDialog").addEventListener("cancel",event=>{event.preventDefault();closeTaskDialog();});
async function chooseTask(id) {
  if (
    busy ||
    catalogBusy ||
    ((dirty||planDirty) && !(await confirmDiscard("入力を破棄して別のタスクを表示します。")))
  )
    return;
  itemId = id;
  drafts.clear();
  state = null;
  dirty = false;
  el("taskEditor").hidden = false;
  if (!el("taskDialog").open) el("taskDialog").showModal();
  fillTaskPresentation();
  el("taskDetails").hidden = false;
  el("changes").hidden = true;
  el("title").textContent = "取得中";
  renderRows();
  controls();
  await call("state");
  await call("refresh");
  return true;
}
async function loadCatalog(refresh, autoSelect = false) {
  if (catalogBusy || busy) return;
  catalogBusy = true;
  controls();
  try {
    const response = await fetch("/api/catalog", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, refresh }),
    });

    const data = await response.json();
    if (!response.ok) throw Error(data.error || "一覧取得失敗");
    catalogError = null;
    catalogState = data;
    projectId = data.projectId;
    const statusFilter = el("taskStatusFilter").value;
    el("taskStatusFilter").replaceChildren(
      new Option("状態すべて", ""),
      ...(data.options || []).map((o) => new Option(o.name, o.id)),
    );
    el("taskStatusFilter").value = (data.options || []).some(
      (o) => o.id === statusFilter,
    )
      ? statusFilter
      : "";
    const project = data.projects.find((p) => p.id === projectId);
    el("projectLink").href = project.url;
    el("source").href = project.url;
    el("project").replaceChildren(
      ...data.projects.map((p) => new Option(p.title, p.id)),
    );
    el("project").value = projectId;
    el("mode").textContent =
      project.mode === "production" ? "実運用" : "試験用";
    el("mode").dataset.test = String(project.mode !== "production");
    el("listStatus").textContent =
      data.error ||
      "最終取得 " +
        (data.lastSuccess
          ? new Date(data.lastSuccess).toLocaleTimeString("ja-JP", {
              hour: "2-digit",
              minute: "2-digit",
            })
          : "未取得");
    el("listStatus").dataset.state = data.error ? "error" : "";
    el("listCount").textContent =
      data.total === null
        ? "未取得"
        : data.items.length + " / " + data.total + "件";
    el("navTaskCount").textContent = data.total ?? "—";
    renderCatalogMetrics();
    renderRows();
    connection();
  } catch (error) {
    catalogError = error.message;
    connection();
    el("listStatus").textContent = "一覧取得失敗 " + error.message;
    el("listStatus").dataset.state = "error";
  } finally {
    catalogBusy = false;
    controls();
    renderRows();
  }
  if (autoSelect && !itemId) {
    const first = catalogState?.items.find((item) => item.editable);
    if (first) await chooseTask(first.id);
  }
}
async function refreshCurrent() {
  if (busy || catalogBusy) return;
  if (
    dirty &&
    !(await confirmDiscard("入力中の変更を破棄して最新の一覧を取得します。"))
  )
    return;
  dirty = false;
  drafts.clear();
  await loadCatalog(true);
  if (itemId) await call("refresh");
}
el("refreshList").onclick = refreshCurrent;
el("taskSearch").oninput = renderRows;
for (const id of ["taskScope", "taskStatusFilter", "taskSort", "taskView"])
  el(id).onchange = renderRows;
function clearTaskFilters() {
  el("taskSearch").value = "";
  el("taskScope").value = "all";
  el("taskStatusFilter").value = "";
  el("taskSort").value = "source";
  el("taskView").value = "all";
}
el("taskFilterReset").onclick = () => {
  clearTaskFilters();
  renderRows();
};
el("project").onchange = async () => {
  if (
    dirty &&
    !(await confirmDiscard("入力を破棄してProjectを切り替えます。"))
  ) {
    el("project").value = projectId;
    return;
  }
  projectId = el("project").value;
  clearTaskFilters();
  drafts.clear();
  itemId = null;
  state = null;
  catalogState = null;
  dirty = false;
  el("tasks").replaceChildren();
  el("listStatus").textContent = "一覧取得中";
  el("listCount").textContent = "";
  el("taskSearch").value = "";
  el("taskEditor").hidden = true;
  el("changes").hidden = true;
  controls();
  await loadCatalog(true);
};
document.addEventListener("dashboard:refresh", refreshCurrent);
document.addEventListener('dashboard:quick-created',async()=>{clearTaskFilters();await loadCatalog(true);});

function renderCatalogMetrics() {
  if (!catalogState || document.body.dataset.view === "home") return;
  el("metricTasksLabel").textContent = "GitHubタスク";
  el("metricTasks").textContent = catalogState.total ?? "—";
  el("metricPending").textContent =
    "未同期 " + catalogState.items.filter((item) => item.pending).length + "件";
}
document.addEventListener("dashboard:view", renderCatalogMetrics);
document.addEventListener("dashboard:open-task", async (event) => {
  if (busy || catalogBusy) return;
  if (
    dirty &&
    !(await confirmDiscard("入力中の変更を破棄し、ホームのタスクを開きます。"))
  )
    return;
  drafts.clear();
  dirty = false;
  const target = event.detail;
  clearTaskFilters();
  document.dispatchEvent(
    new CustomEvent("dashboard:show-panel", { detail: { panel: "tasks" } }),
  );
  if (target.projectId !== projectId) {
    projectId = target.projectId;
    itemId = null;
    state = null;
    catalogState = null;
    el("taskEditor").hidden = true;
    el("taskSearch").value = "";
    await loadCatalog(false, false);
  }
  if (
    catalogState?.items.some(
      (item) => item.id === target.itemId && item.editable,
    )
  )
    await chooseTask(target.itemId);
  else {
    el("listStatus").textContent =
      "対象タスクを開けません。一覧を更新して元のProjectを確認してください。";
  }
});
window.addEventListener("beforeunload", (event) => {
  if (drafts.dirty || planDirty) {
    event.preventDefault();
    event.returnValue = "";
  }
});
controls();
await loadCatalog(true);
setInterval(() => {
  if (
    !dirty && !planDirty &&
    !document.hidden &&
    document.body.dataset.view !== "home" &&
    !busy &&
    !catalogBusy
  ) {
    if (itemId) call("refresh");
    else loadCatalog(true);
  }
}, pollMs);
setInterval(age, 5000);
