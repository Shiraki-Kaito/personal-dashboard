// DOMから取得したリンク文字列を解析するだけ。JavaScriptリンクを実行しない。
export function kitCourseReference(onclick) {
  const match = /^openESyllabus\('(20\d{2})','([A-Z0-9]+)'\);?$/.exec(
    onclick || "",
  );
  return match ? { termId: match[1], courseId: match[2] } : null;
}

export function kitReportReference(href, termId) {
  if (!/^20\d{2}$/.test(termId || "")) return null;
  const match = /^javascript:execReport\('(P\d+)','([A-Z0-9]+)'\);?$/.exec(
    href || "",
  );
  return match ? { termId, courseId: match[2], assignmentId: match[1] } : null;
}

export function kitAssignmentReference(href, termId, type) {
  if (type === "レポート課題") return kitReportReference(href, termId);
  if (!/^20\d{2}$/.test(termId || "")) return null;
  if (type === "クイズ小テスト") {
    const m =
      /^javascript:execQuiz\('(20\d{2})','([A-Z0-9]+)','(Q\d+)'\);?$/.exec(
        href || "",
      );
    return m && m[1] === termId
      ? { termId, courseId: m[2], assignmentId: `quiz-${m[3]}` }
      : null;
  }
  if (type === "ポートフォリオ") {
    const m = /^javascript:execPortfolio\('(P\d+)','([A-Z0-9]+)'\);?$/.exec(
      href || "",
    );
    return m
      ? { termId, courseId: m[2], assignmentId: `portfolio-${m[1]}` }
      : null;
  }
  if (type === "アンケート") {
    const m =
      /^javascript:execEnq\('(20\d{2})','([A-Z0-9]+)','(E\d+)'\);?$/.exec(
        href || "",
      );
    return m && m[1] === termId
      ? { termId, courseId: m[2], assignmentId: `enq-${m[3]}` }
      : null;
  }
  if (type === "自己点検") {
    const m =
      /^javascript:execAssEtm\('(20\d{2})','([A-Z0-9]+)','([1-9]\d*)','(\d+)'\);?$/.exec(
        href || "",
      );
    return m && m[1] === termId
      ? { termId, courseId: m[2], assignmentId: `self-${m[3]}-${m[4]}` }
      : null;
  }
  return null;
}

// 一覧と授業ページの同名対応が一意の時だけ採用する。タイトルは恒久IDにしない。
export function matchKitReportIdentity(row, listRows, links) {
  return matchKitAssignmentIdentity(row, listRows, links);
}
export function matchKitAssignmentIdentity(row, listRows, links) {
  return diagnoseKitAssignmentIdentity(row, listRows, links).identity;
}

// 原文やURLを診断に含めず、識別を止めた理由だけを返す。
export function diagnoseKitAssignmentIdentity(row, listRows, links) {
  const stopped = (reason) => ({ identity: null, reason });
  const course = kitCourseReference(row.courseAction);
  if (!course) return stopped("invalid-course");
  const peers = listRows.filter(
    (other) =>
      other.courseAction === row.courseAction &&
      other.type === row.type &&
      other.title === row.title,
  );
  if (peers.length !== 1) return stopped("ambiguous-list-title");
  const label =
    row.type === "ポートフォリオ" ? "達成度評価ポートフォリオ" : row.type;
  const matches = links
    .filter((link) => link.text === `【${label}】：${row.title}`)
    .map((link) => kitAssignmentReference(link.href, course.termId, row.type));
  if (!matches.length) return stopped("missing-title-link");
  if (matches.length !== 1) return stopped("ambiguous-title-link");
  if (!matches[0]) return stopped("unsupported-link");
  if (matches[0].courseId !== course.courseId)
    return stopped("course-mismatch");
  return { identity: matches[0], reason: null };
}
