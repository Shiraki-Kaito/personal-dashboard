import { isExcludedMinutesTab } from "./weekly-report.js";
// Docsの表を行・列の対応を保って解析する。書式不明はタスク単位に絞れないため停止対象。
export function documentTableFacts(document, source, reporter, helpers) {
  const { dateIn, samePerson, normalizedText, progressStage, unfinished } =
    helpers;
  const facts = [],
    checks = [],
    dates = [];
  const cellDate = (value) =>
    /^20\d\d[年/.-]\d{1,2}[月/.-]\d{1,2}日?(?:\s*[（(][月火水木金土日](?:曜日)?[）)])?$/.test(
      value,
    )
      ? dateIn(value)
      : null;
  const key = (value) => normalizedText(value).toLowerCase();
  const paragraphText = (p) =>
    (p?.elements || [])
      .map(
        (e) =>
          e.textRun?.content ||
          e.person?.personProperties?.name ||
          e.dateElement?.dateElementProperties?.displayText ||
          "",
      )
      .join("")
      .trim();
  const cellText = (cell) =>
    (cell.content || [])
      .map((item) => paragraphText(item.paragraph))
      .filter(Boolean)
      .join("\n");
  // 連絡先一覧の人物チップを作業本文と誤認しない。
  // 空白以外の通常テキスト・日付・その他の要素があれば名簿と断定しない。
  const contactCell = (cell) => {
    const content = cell.content || [];
    return content.every(
      (item) =>
        item.paragraph &&
        (item.paragraph.elements || []).every(
          (element) =>
            element.person?.personProperties?.name ||
            (element.textRun && !element.textRun.content?.trim()),
        ),
    );
  };
  const issue = (message, task, heading) =>
    checks.push({
      code: "doc_table",
      sourceId: source.id,
      message,
      heading,
      ...(task ? { taskKey: key(task), scope: "task" } : {}),
    });
  function table(item, tabId, tabTitle, meetingDate) {
    const rows = item.table.tableRows || [];
    const heading = tabTitle + " / 表 " + (item.startIndex || 0);
    if (!rows.length) return;
    const width = rows[0].tableCells?.length || 0;
    if (
      rows.length > 1000 ||
      width > 32 ||
      rows.some(
        (row) =>
          row.tableCells?.length !== width ||
          row.tableCells.some(
            (cell) =>
              (cell.tableCellStyle?.rowSpan ?? 1) !== 1 ||
              (cell.tableCellStyle?.columnSpan ?? 1) !== 1 ||
              (cell.content || []).some(
                (item) =>
                  item.table || (item.paragraph?.bullet?.nestingLevel || 0) > 0,
              ),
          ),
      )
    ) {
      issue(
        "結合セル・入れ子・階層付き箇条書き・不均一な列数・表の上限により作業の対応を確定できません",
        null,
        heading,
      );
      return;
    }
    const values = rows.map((row) => row.tableCells.map(cellText));
    const headers = values[0].map((value) => value.normalize("NFKC").trim());
    const find = (pattern) => {
      const indexes = headers.flatMap((value, index) =>
        pattern.test(value) ? [index] : [],
      );
      return indexes.length === 1 ? indexes[0] : indexes.length ? -2 : -1;
    };
    const title = find(
        /^(タスク|作業|作業内容|対応事項|対応内容|内容|取り組み)$/,
      ),
      owner = find(/^(担当|担当者|責任者|氏名|名前)$/),
      state = find(/^(状態|ステータス|進捗)$/);
    const date = find(/^(記録日|報告日|確認日|議事録日|日付)$/),
      doneDate = find(/^(完了日|実施日|公開日|承認日)$/),
      due = find(/^(期限|締切|予定日)$/);
    const done = find(/^(完了|完了タスク|Done)$/i),
      next = find(/^(Next\s*Actions?|次にすること|TODO|未完了)$/i);
    // 名前・空欄・人物チップだけの名簿表には作業状態がない。
    if (
      owner >= 0 &&
      title < 0 &&
      state < 0 &&
      done < 0 &&
      next < 0 &&
      values
        .slice(1)
        .every((row, rowIndex) =>
          row.every(
            (text, i) =>
              i === owner ||
              !text.trim() ||
              (!headers[i] && contactCell(rows[rowIndex + 1].tableCells[i])),
          ),
        )
    )
      return;
    if ([title, owner, state, date, doneDate, due, done, next].includes(-2)) {
      issue("同じ意味の列が複数あり対応を確定できません", null, heading);
      return;
    }
    const matrix = title < 0 && owner >= 0 && (done >= 0 || next >= 0);
    // 状態のない対応事項一覧は作業を特定できても未完了とは断定できない。
    // 列の役割が明確な場合だけ作業単位の確認事項とし、事実は生成しない。
    if (
      title >= 0 &&
      owner >= 0 &&
      state === -1 &&
      done === -1 &&
      next === -1 &&
      new Set(headers).size === headers.length &&
      headers.every(
        (value, i) =>
          [title, owner, date, doneDate, due].includes(i) ||
          /^(No\.?|番号)$/i.test(value),
      )
    ) {
      for (const row of values.slice(1)) {
        if (!row.some(Boolean)) continue;
        const subject = row[title].trim();
        issue(
          subject && !subject.includes("\n")
            ? "状態欄がないため完了・未完了を確定できません"
            : "状態のない表で作業名を一意に確定できません",
          subject && !subject.includes("\n") ? subject : null,
          heading,
        );
      }
      return;
    }
    if (
      (!matrix && (title < 0 || state < 0)) ||
      owner < 0 ||
      new Set(headers).size !== headers.length
    ) {
      issue(
        "表の作業・担当・状態の見出しを一意に判定できません（列見出し: " +
          headers
            .map((value) => value.slice(0, 40) || "空欄")
            .join(" / ")
            .slice(0, 180) +
          "）",
        null,
        heading,
      );
      return;
    }
    for (let index = 1; index < values.length; index++) {
      const row = values[index];
      if (!row.some(Boolean)) continue;
      const tasks = matrix
        ? [done, next]
            .filter((i) => i >= 0)
            .flatMap((i) =>
              row[i]
                .split("\n")
                .map((text) => ({
                  subject: text.trim(),
                  state: i === done ? "完了" : "TODO",
                }))
                .filter((x) => x.subject),
            )
        : [{ subject: row[title].trim(), state: row[state].trim() }];
      if (!tasks.length) continue;
      for (const task of tasks) {
        const subject = task.subject;
        if (!subject || (!matrix && subject.includes("\n"))) {
          issue("一行の作業名を一意に確定できません", null, heading);
          continue;
        }
        const person = row[owner].trim();
        const kind = /^(完了|済|実施済|公開済|承認済)$/.test(task.state)
          ? "done"
          : /^(TODO|Next Actions?|未完了|未着手|作業中|進行中|対応中|予定)$/i.test(
                task.state,
              )
            ? "next"
            : null;
        const statedDate = date >= 0 ? row[date].trim() : "";
        const completed = doneDate >= 0 ? row[doneDate].trim() : "";
        const eventDate =
          kind === "done" && completed
            ? cellDate(completed)
            : statedDate
              ? cellDate(statedDate)
              : meetingDate;
        const dueText = due >= 0 ? row[due].trim() : "";
        if (
          !person ||
          !kind ||
          !eventDate ||
          (dueText && !cellDate(dueText)) ||
          (kind === "done" && unfinished.test(subject))
        ) {
          issue(
            "担当・状態・記録日・期限または完了の整合性を確認してください",
            subject,
            heading,
          );
          continue;
        }
        dates.push(eventDate);
        facts.push({
          text: subject,
          kind,
          personal: samePerson(person, reporter),
          owner: person,
          date: eventDate,
          meetingDate,
          heading,
          path: heading + " / 行 " + (index + 1),
          stage: progressStage(subject),
          due: dueText ? cellDate(dueText) : null,
          entity: null,
          sourceId: source.id,
          tabId,
          index: item.startIndex || 0,
          taskKey: key(subject),
          dateBasis:
            completed && kind === "done"
              ? "表に明記された完了日"
              : "表の記録日または議事録の日付",
        });
      }
    }
  }
  function body(items, tabId, tabTitle) {
    let meetingDate = dateIn(tabTitle);
    for (const item of items || []) {
      if (item.paragraph) {
        const text = paragraphText(item.paragraph);
        if (/定例|議事録|MTG|Meeting|^20\d\d[年/.-]\d/i.test(text))
          meetingDate = dateIn(text) || meetingDate;
      }
      if (item.table) table(item, tabId, tabTitle, meetingDate);
    }
  }
  function tabs(items, depth = 0) {
    if (depth > 12) return;
    for (const tab of items || []) {
      const title = tab.tabProperties?.title || "";
      if (isExcludedMinutesTab(title)) continue;
      body(
        tab.documentTab?.body?.content,
        tab.tabProperties?.tabId || "",
        title,
      );
      tabs(tab.childTabs, depth + 1);
    }
  }
  if (document.tabs?.length) tabs(document.tabs);
  else body(document.body?.content, "", "本文");
  return { facts, checks, dates };
}
