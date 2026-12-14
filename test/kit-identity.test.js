import test from "node:test";
import assert from "node:assert/strict";
import {
  kitCourseReference,
  kitReportReference,
  matchKitReportIdentity,
} from "../scripts/kit-identity.mjs";

const row = {
  courseAction: "openESyllabus('2026','E000000001')",
  type: "レポート課題",
  title: "架空の課題",
};
const link = {
  text: "【レポート課題】：架空の課題",
  href: "javascript:execReport('P000000001','E000000001');",
};
test("実画面で確認したリンク形式から年度・授業・課題を分離する", () => {
  assert.deepEqual(kitCourseReference(row.courseAction), {
    termId: "2026",
    courseId: "E000000001",
  });
  const id = matchKitReportIdentity(row, [row], [link]);
  assert.equal(id.assignmentId, "P000000001");
  assert.deepEqual(
    matchKitReportIdentity(
      { ...row, title: "改題" },
      [{ ...row, title: "改題" }],
      [{ ...link, text: "【レポート課題】：改題" }],
    ),
    id,
  );
  assert.notDeepEqual(kitReportReference(link.href, "2027"), id);
});
test("同名・切詰め・別授業・未対応形式・任意スクリプトを識別不能にする", () => {
  assert.equal(matchKitReportIdentity(row, [row, row], [link]), null);
  assert.equal(matchKitReportIdentity(row, [row], [link, link]), null);
  assert.equal(
    matchKitReportIdentity(row, [row], [{ ...link, text: link.text + "続き" }]),
    null,
  );
  assert.equal(
    matchKitReportIdentity(
      row,
      [row],
      [{ ...link, href: link.href.replace("E000000001", "E000000002") }],
    ),
    null,
  );
  assert.equal(
    matchKitReportIdentity({ ...row, type: "アンケート" }, [row], [link]),
    null,
  );
  assert.equal(kitReportReference(link.href + "alert(1)", "2026"), null);
  assert.equal(kitCourseReference(row.courseAction + ";alert(1)"), null);
});
