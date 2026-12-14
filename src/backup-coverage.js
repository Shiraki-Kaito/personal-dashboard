// 総合バックアップv4に追加したデータの現在の件数だけを返す。
// 本文・氏名・参照URL・認証情報を診断レスポンスへ持ち込まない。
export async function backupCoverage(storage) {
  const result = {
    noteDrafts: { count: null, limited: false },
    progressReports: { count: null, limited: false },
  };
  try {
    const records = await storage.list({prefix:'notes:draft:', limit:21});
    result.noteDrafts = {count:records.size, limited:records.size >= 21};
  } catch { /* 件数不明を0件として扱わない。 */ }
  try {
    const index = await storage.get('drive:progress:index');
    if (index === undefined || index === null) result.progressReports.count = 0;
    else if (Array.isArray(index.records)) result.progressReports.count = index.records.length;
  } catch { /* 他方の診断と既存の障害情報は表示を続ける。 */ }
  return result;
}
