export const taskCategories = ['就活','学校','研究室','カンファレンス','プライベート','その他'];
// 既存の任意の案件名も失わない。選択肢の描画では必ずtextContentを使う。
export function taskCategoryOptions(current = '') {
  return ['', ...taskCategories, ...(current && !taskCategories.includes(current) ? [current] : [])];
}
