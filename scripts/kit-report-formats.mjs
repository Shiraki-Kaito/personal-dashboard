
import { createHash } from "node:crypto";

// 資料本文・自由記述を送信形式に入れず、明示された形式欄だけを列挙値に変換する。
export function reportFormats(result) {
  const values = [...(result.summary || []), ...(result.reference || [])]
    .filter(([name]) => ["提出形式","ファイル形式","提出ファイル形式"].includes(name))
    .map(([,value]) => String(value).trim().toUpperCase().replace(/^\./,""));
  return [...new Set(values.filter(value => ["PDF","DOCX","PPTX","XLSX","ZIP","CSV","TXT"].includes(value)))];
}

export async function enrichReportFormats(rows, previous, range, session, now = Date.now()) {
  const eligible = rows.filter(row => row.identity && row.type === "レポート課題" &&
    row.status === "未提出" && Date.parse(row.deadline) >= now);
  for (const row of eligible) {
    const prior = Object.values(previous?.items || {}).find(entry =>
      entry.row.title === row.title && ["termId","courseId","assignmentId"].every(key =>
        entry.row.identity?.[key] === row.identity[key]));
    if (prior?.row.formatAttemptAt) row.formatAttemptAt = prior.row.formatAttemptAt;
    if (prior?.row.formatCheckedAt) {
      row.formatCheckedAt = prior.row.formatCheckedAt;
      row.formats = prior.row.formats;
    }
  }
  const row = eligible.sort((a,b) => (a.formatAttemptAt || 0)-(b.formatAttemptAt || 0) ||
    Date.parse(a.deadline)-Date.parse(b.deadline))[0];
  if (!row || now-(row.formatAttemptAt || 0)<3600000) return;
  row.formatAttemptAt = now;
  // 定期取得の負荷を抑えるため、各回1件だけ追加照会する。
  const {registerMaterials} = await import("../../kit-portal-mcp/dist/materials.js");
  const handlers = new Map();
  registerMaterials({registerTool:(name, schema, handler)=>handlers.set(name,handler)},session,fn=>fn());
  const {courses} = await handlers.get("list_materials")(range);
  const matches = courses.filter(course => course.label === row.course && course.year === row.identity.termId);
  if (matches.length !== 1) return;
  const action = "openESyllabus('" + row.identity.termId + "','" + row.identity.courseId + "')";
  const courseIds = [action,action+";"].map(value => createHash("sha256")
    .update(JSON.stringify([value])).digest("hex").slice(0,24));
  if (!courseIds.includes(matches[0].id)) return;
  const result = await handlers.get("get_submission_requirements")({...range,course_id:matches[0].id,title:row.title});
  if (result.course !== row.course || result.title !== row.title || result.listRecord?.deadline !== row.deadline || result.listRecord?.status !== row.status) return;
  row.formats = reportFormats(result);
  row.formatCheckedAt = now;
}
