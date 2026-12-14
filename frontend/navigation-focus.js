// タブ移動は閲覧の操作。タッチ端末では文字入力を始めず見出しへ移す。
export function navigationFocusId(focusId, { pointerType = "", finePointer = false } = {}) {
  const readingTargets = { taskSearch: "tasksHeading", driveSearch: "driveHeading" };
  const touchInteraction = pointerType === "touch" || pointerType === "pen";
  return readingTargets[focusId] && (!finePointer || touchInteraction)
    ? readingTargets[focusId]
    : focusId;
}
