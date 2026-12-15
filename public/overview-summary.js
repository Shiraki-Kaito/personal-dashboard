import { calendarEventText } from "./calendar-cards.js";

// 概要では件数と直近2件だけを示す。元の一覧・確認状態・並び順は変更しない。
export function overviewSummary(state, now = Date.now()) {
  const tasks = (state.tasks || []).filter(task => task.category === "priority");
  const groups = (state.agenda?.groups || []).filter(group => group.pending || (group.caseState?.status || "open") === "open");
  const history = (state.agenda?.caseHistory || []).filter(record=>record.status === "open");
  const events = (state.calendar?.events || []).filter(event =>
    Date.parse(event.end.dateTime || event.end.date + "T00:00:00+09:00") > now,
  );
  const plan=dailyPlan(state,now);
  const teams = state.drive?.groups?.highlighted || [];
  return {
    tasks: { count:tasks.length, lines:[...tasks,...plan.picks].slice(0,2).map(task=>[task.reasons?.[0] || task.plan?.group,task.title].filter(Boolean).join(' · ')),
      hint:!state.sources?.length || state.sources.some(source=>source.stale) ? "保存情報・取得状況を確認" : tasks.length ? "状態・期限を確認" : plan.picks.length ? "今日の候補 "+plan.picks.length+"件" : "要確認のタスクはありません" },
    mail: { count:groups.length+history.length, lines:[...groups,...history].slice(0,2).map(group=>[group.label,group.suggestion?.title,(group.proposalTimings || group.timings || [])[0]?.display].filter(Boolean).join(" · ")),
      hint:!state.agenda?.accounts?.length ? "メールは未接続" : state.agenda?.pending ? "登録結果が未確認です" : (groups.length+history.length ? groups[0]?.priority?.label || "押して対応内容を確認" : "未対応の重要案件はありません") },
    calendar: { count:events.length, colors:events.slice(0,2).map(event=>event.colorId || "default"), lines:events.slice(0,2).map(event=>event.title + " · " + calendarEventText(event)),
      hint:state.calendar?.complete ? "今日から7日間・日本時間" : "保存情報・取得状況を確認" },
    drive: { count:teams.length, lines:teams.slice(0,4).map(group=>{
      const update=group.updates?.[0] || group.latest;
      const progress=group.status && group.status!=="未設定" ? group.status : "";
      return [group.name,progress,group.nextAction || [update?.lastModifiedBy,update?.name].filter(Boolean).join(" · ")].filter(Boolean).join(" · ");
    }),
      hint:state.drive?.stale || !state.drive?.connected ? "保存情報・取得状況を確認" : "チーム別の進捗・更新" },
  };
}


export function dailyPlan(state, now=Date.now()){
  const today=new Date(now+9*3600000).toISOString().slice(0,10);
  const tomorrow=Date.parse(today+"T00:00:00+09:00")+86400000;
  const active=(state.tasks || []).filter(t=>t.category!=="done"&&!t.archived&&t.actionable&&t.fieldsComplete&&!t.pending&&!t.stale&&t.accessible!==false);
  const byDue=(a,b)=>(a.due||"9999").localeCompare(b.due||"9999")||a.title.localeCompare(b.title,"ja");
  const waiting=active.filter(t=>t.plan?.lane==="waiting").sort(byDue);
  const available=active.filter(t=>t.plan?.lane!=="waiting");
  const urgent=available.filter(t=>t.due && t.due<=today).sort(byDue);
  const rest=available.filter(t=>!t.due||t.due>today);
  const ranked=rest.filter(t=>t.plan?.lane!=="later" && (t.plan?.focus || t.due || ["進行中","対応中","In Progress"].includes(t.statusName)))
    .sort((a,b)=>Number(!!b.plan?.focus)-Number(!!a.plan?.focus)||byDue(a,b));
  const picks=ranked.slice(0,5);
  const later=rest.filter(t=>!picks.includes(t)).sort(byDue);
  const events=(state.calendar?.events||[]).filter(e=>{
    const start=Date.parse(e.start.dateTime || e.start.date+"T00:00:00+09:00");
    const end=Date.parse(e.end.dateTime || e.end.date+"T00:00:00+09:00");
    return start<tomorrow && end>now;
  });
  return {urgent,picks,later,waiting,events};
}
