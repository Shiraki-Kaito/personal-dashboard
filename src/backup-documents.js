import { noteDrafts } from './note-drafts.js';
import { exportProgressReports, previewProgressRestore, restoreProgressReports } from './progress-reports.js';
import { InputError } from './sync.js';

// 個別保存と同じ検証・分割形式を使い、総合復元の単一トランザクション用に展開する。
export async function documentRestoreEntries(documents) {
  if (!documents || !documents.noteDrafts || !Object.hasOwn(documents, 'progressReports'))
    throw new InputError('下書き・報告履歴の保存範囲が不明です');
  const entries = new Map();
  const stage = {
    get: async key => entries.get(key),
    put: async (key, value) => { entries.set(key, value); },
    list: async ({ prefix = '' } = {}) => new Map([...entries].filter(([key]) => key.startsWith(prefix))),
    transaction: async action => action(stage),
  };
  await noteDrafts(stage, { action: 'draftRestore', backup: documents.noteDrafts, confirmed: true });
  const reports = documents.progressReports;
  if (reports !== null) {
    const plan = await previewProgressRestore(stage, reports.scope, reports);
    await restoreProgressReports(stage, reports.scope, { backup: reports, confirm: true, checksum: plan.checksum, expectedRevision: plan.expectedRevision });
  }
  return entries;
}

export async function createDocumentBackup(storage) {
  const index = await storage.get('drive:progress:index');
  if (!index && (await storage.list({prefix:'drive:progress:record:',limit:1})).size)
    throw new InputError('報告の索引が見つかりません。履歴を省略せずバックアップを停止しました');
  const documents = {
    noteDrafts: await noteDrafts(storage, { action: 'draftExport' }),
    progressReports: index ? await exportProgressReports(storage, index.scope) : null,
  };
  // 除外ノートや壊れた履歴を保存成功として扱わない。
  await documentRestoreEntries(documents);
  return documents;
}
