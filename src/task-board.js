import { InputError } from './sync.js';
const maximumTasks = 1000;
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value);
// GitHubの状態・期限とは別の、本人用の表示分類だけを保持する。
export function normalizeTaskBoard(value) {
  if (!value || !identifier(value.projectId) || typeof value.revision !== 'string' || !Array.isArray(value.records) || value.records.length > maximumTasks) throw new InputError('タスク表示設定が不正です');
  const ids = new Set();
  const records = value.records.map(record => {
    if (!record || !identifier(record.id) || ids.has(record.id) || typeof record.focus !== 'boolean' || !['active','waiting','later'].includes(record.lane) || typeof record.group !== 'string' || record.group.length > 80 || /[\u0000-\u001f]/.test(record.group)) throw new InputError('タスクの分類が不正です');
    ids.add(record.id);
    return {id:record.id,focus:record.focus,lane:record.lane,group:record.group.trim()};
  });
  return {projectId:value.projectId,revision:value.revision,records};
}
export async function taskBoard(storage, projectId, input) {
  if (!identifier(projectId)) throw new InputError('対象Projectが不正です');
  const key = 'task-board:' + projectId;
  const read = async tx => normalizeTaskBoard(await tx.get(key) || {projectId,revision:'',records:[]});
  if (!input) return read(storage);
  return storage.transaction(async tx => {
    const board = await read(tx);
    if (input.revision !== board.revision) throw new InputError('別の画面で分類が変更されました。一覧を更新してください');
    const catalog = await tx.get('catalog:' + projectId);
    if (!catalog?.items?.some(item => item.id === input.record?.id && item.editable)) throw new InputError('分類できるタスクが見つかりません。一覧を更新してください');
    const records = board.records.filter(record => record.id !== input.record.id);
    records.push(input.record);
    const next = normalizeTaskBoard({projectId,revision:crypto.randomUUID(),records});
    await tx.put(key,next);
    return next;
  });
}
