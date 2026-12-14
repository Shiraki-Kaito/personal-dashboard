import test from "node:test";
import assert from "node:assert/strict";
import {navigationFocusId} from "../frontend/navigation-focus.js";

test("スマホ・タブレットではタスクとDriveの検索欄へ自動移動しない", () => {
  for (const pointerType of ["", "touch", "pen", "mouse"])
    for (const [input, heading] of [["taskSearch", "tasksHeading"], ["driveSearch", "driveHeading"]])
      assert.equal(navigationFocusId(input, {pointerType, finePointer:false}), heading);
});
test("PCのマウスとキーボード操作では検索欄への移動を維持する", () => {
  for (const pointerType of ["", "mouse"])
    assert.equal(navigationFocusId("taskSearch", {pointerType, finePointer:true}), "taskSearch");
});
test("タッチ対応PCのタッチ・ペン操作も文字入力を始めない", () => {
  for (const pointerType of ["touch", "pen"])
    assert.equal(navigationFocusId("taskSearch", {pointerType, finePointer:true}), "tasksHeading");
});
test("入力開始を明示した操作や他の見出しは変更しない", () => {
  for (const id of ["notesHeading", "agendaHeading", "agendaAccount", undefined])
    assert.equal(navigationFocusId(id), id);
});
