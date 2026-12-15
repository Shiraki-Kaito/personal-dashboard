
import test from "node:test";
import assert from "node:assert/strict";
import { reportFormats } from "../scripts/kit-report-formats.mjs";
test("提出形式欄だけを保存し、自由記述・添付名・受付可能形式は除外する",()=>{
  assert.deepEqual(reportFormats({summary:[["注意事項","PDF"],["提出形式",".pdf"]],reference:[["提出形式","PDF"],["提出形式","任意の個人情報"]],attachment:{label:"sample.docx"},acceptedTypes:[".pptx"]}),["PDF"]);
});
