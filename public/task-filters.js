const japanOffsetMs = 9 * 60 * 60 * 1000;
const dayMs = 24 * 60 * 60 * 1000;
export function taskFacts(item, options = [], completedOptions) {
  const known = item.fieldsComplete === true;
  const option = options.find((o) => o.id === item.status);
  const completed =
    completedOptions ||
    options.filter((o) => ["Done", "完了"].includes(o.name)).map((o) => o.id);
  const validDate =
    typeof item.due === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(item.due) &&
    Number.isFinite(Date.parse(item.due)) &&
    new Date(item.due).toISOString().slice(0, 10) === item.due;
  return {
    done: known && completed.includes(item.status),
    due: known && validDate ? item.due : null,
    label: !known
      ? "状態・期限未確認"
      : option?.name || (item.status ? "状態を再確認" : "状態未設定"),
  };
}
export function filterTasks(
  items,
  {
    query = "",
    scope = "all",
    status = "",
    sort = "source",
    options = [],
    completedOptions,
    now = Date.now(),
  } = {},
) {
  const today = new Date(now + japanOffsetMs).toISOString().slice(0, 10);
  const day = new Date(today + "T00:00:00Z").getUTCDay();
  const monday = Date.parse(today) - ((day + 6) % 7) * dayMs;
  const weekStart = new Date(monday).toISOString().slice(0, 10);
  const weekEnd = new Date(monday + 6 * dayMs).toISOString().slice(0, 10);
  const search = query.trim().toLocaleLowerCase();
  const result = items.filter((item) => {
    const facts = taskFacts(item, options, completedOptions);
    if (!item.title.toLocaleLowerCase().includes(search)) return false;
    if (status && (!item.fieldsComplete || item.status !== status))
      return false;
    if (scope === "pending") return !!item.pending;
    if (scope === "all") return true;
    if (item.archived || !item.accessible) return false;
    if (scope === "open") return !facts.done;
    if (scope === "overdue")
      return !facts.done && facts.due && facts.due < today;
    if (scope === "week")
      return (
        !facts.done &&
        facts.due &&
        facts.due >= weekStart &&
        facts.due <= weekEnd
      );
    return false;
  });
  if (sort === "due")
    result.sort((a, b) => {
      const left = taskFacts(a, options, completedOptions).due;
      const right = taskFacts(b, options, completedOptions).due;
      return (left || "9999-99-99").localeCompare(right || "9999-99-99");
    });
  return result;
}
