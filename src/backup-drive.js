import { backupDriveToken } from "./backup-drive-auth.js";
import { InputError } from "./sync.js";
const marker = "personal-dashboard-encrypted-backup-v1";
const folderKey = "backup:folder";
const validId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(value);
const fields =
  "id,name,mimeType,trashed,shared,driveId,owners(emailAddress,me),parents,appProperties,size,createdTime,modifiedTime";
function requirePrivate(file, credential) {
  if (
    !file ||
    file.trashed !== false ||
    file.shared !== false ||
    file.driveId ||
    !Array.isArray(file.owners) ||
    file.owners.length !== 1 ||
    file.owners[0].me !== true ||
    file.owners[0].emailAddress?.toLowerCase() !== credential.email
  )
    throw new InputError(
      "本人専用の保存先を確認できません。共有・所有者・削除状態を確認してください",
    );
}
async function client(env, storage, send) {
  const credential = await backupDriveToken(env, storage, send);
  const request = async (path, options = {}) => {
    const response = await send("https://www.googleapis.com/" + path, {
      ...options,
      headers: {
        ...options.headers,
        Authorization: "Bearer " + credential.token,
      },
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 401)
      await storage.put("backup:credential", { ...credential, invalid: true });
    if (!response.ok)
      throw new InputError(
        "バックアップ用Driveの取得・保存に失敗しました。再認可・空き容量・権限を確認してください",
      );
    return response;
  };
  const json = async (path, options) => (await request(path, options)).json();
  const generateId = async () => {
    const value = await json(
      "drive/v3/files/generateIds?count=1&space=drive&type=files",
    );
    if (!validId(value.ids?.[0]))
      throw new InputError("保存IDを取得できません");
    return value.ids[0];
  };
  const metadata = (id) => {
    if (!validId(id)) throw new InputError("保存IDが不正です");
    return json(
      "drive/v3/files/" + id + "?fields=" + encodeURIComponent(fields),
    );
  };
  return { credential, request, json, generateId, metadata };
}
export async function backupFolderView(storage) {
  const folder = await storage.get(folderKey);
  return folder
    ? {
        id: folder.id,
        name: folder.name,
        ready: folder.ready === true,
        url: "https://drive.google.com/drive/folders/" + folder.id,
      }
    : null;
}
// 明示的な本人操作だけでマイドライブ直下に新規作成。既存フォルダや共有設定は変更しない。
export async function createBackupFolder(env, storage, send = fetch) {
  const api = await client(env, storage, send);
  let folder = await storage.get(folderKey);
  if (!folder) {
    folder = {
      id: await api.generateId(),
      name: "personal-dashboard-backups",
      accountId: api.credential.accountId,
      ready: false,
    };
    await storage.put(folderKey, folder);
    try {
      await api.json("drive/v3/files?fields=id", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: folder.id,
          name: folder.name,
          mimeType: "application/vnd.google-apps.folder",
          appProperties: { backupPurpose: marker },
        }),
      });
    } catch {
      /* 同じIDで読取確認。新しいフォルダを再作成しない。 */
    }
  }
  if (folder.accountId !== api.credential.accountId)
    throw new InputError("保存先のアカウントが異なります");
  const current = await api.metadata(folder.id);
  requirePrivate(current, api.credential);
  if (
    current.mimeType !== "application/vnd.google-apps.folder" ||
    current.appProperties?.backupPurpose !== marker
  )
    throw new InputError("専用フォルダではありません");
  await storage.put(folderKey, { ...folder, name: current.name, ready: true });
  return backupFolderView(storage);
}
export async function createBackupDriveDestination(env, storage, send = fetch) {
  const api = await client(env, storage, send),
    folder = await storage.get(folderKey);
  if (!folder?.ready || folder.accountId !== api.credential.accountId)
    throw new InputError("本人専用バックアップフォルダを作成してください");
  const checkFolder = async () => {
    const value = await api.metadata(folder.id);
    requirePrivate(value, api.credential);
    if (
      value.mimeType !== "application/vnd.google-apps.folder" ||
      value.appProperties?.backupPurpose !== marker
    )
      throw new InputError("保存先を確認できません");
  };
  await checkFolder();
  return {
    scope: "drive:" + api.credential.accountId + ":" + folder.id,
    reserve: api.generateId,
    async list() {
      let pageToken;
      const objects = [],
        pages = new Set();
      do {
        const params = new URLSearchParams({
          q: "'" + folder.id + "' in parents and trashed = false",
          pageSize: "100",
          fields: "nextPageToken,incompleteSearch,files(id,name,size,createdTime,modifiedTime,mimeType,shared,ownedByMe,appProperties)",
          spaces: "drive",
        });
        if (pageToken) params.set("pageToken", pageToken);
        const result = await api.json("drive/v3/files?" + params);
        if (result.incompleteSearch || !Array.isArray(result.files))
          throw new InputError("バックアップ一覧が不完全です");
        for (const file of result.files) {
          if (
            !validId(file.id) ||
            objects.some((value) => value.key === file.id)
          )
            throw new InputError("バックアップ一覧が不整合です");
          const managed = file.ownedByMe === true && file.shared === false &&
            file.mimeType === "application/json" && file.appProperties?.backupPurpose === marker &&
            /^backup-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\.json$/.test(file.name);
          objects.push({ key: file.id, managed, trigger:file.appProperties?.backupTrigger, protected:file.appProperties?.protected==="true" || file.modifiedTime!==file.createdTime, created: Date.parse(file.createdTime), bytes: Number(file.size) });
        }
        pageToken = result.nextPageToken;
        if (pageToken && (typeof pageToken !== "string" || pages.size >= 9))
          throw new InputError("バックアップ一覧の取得範囲を確認してください");
        if (pageToken && pages.has(pageToken))
          throw new InputError("バックアップのページ取得が不整合です");
        pages.add(pageToken);
        if (objects.length >= 120) return { objects, truncated: !!pageToken };
      } while (pageToken);
      return { objects, truncated: false };
    },
    async trash(row) {
      await checkFolder();
      const file=await api.metadata(row.key);
      requirePrivate(file,api.credential);
      if(file.id!==row.key || file.parents?.length!==1 || file.parents[0]!==folder.id ||
         file.appProperties?.backupPurpose!==marker || file.appProperties.backupTrigger!=="cron" ||
         file.appProperties.protected==="true" || file.mimeType!=="application/json" ||
         Date.parse(file.createdTime)!==row.created || file.modifiedTime!==file.createdTime || Number(file.size)!==row.bytes)
        throw new InputError("対象世代を再確認できません");
      const result=await api.json("drive/v3/files/"+row.key+"?fields=id,trashed",{
        method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({trashed:true})});
      if(result.id!==row.key || result.trashed!==true || (await api.metadata(row.key)).trashed!==true)
        throw new InputError("ゴミ箱への移動結果を確認できません");
    },
    async put(id, text, trigger) {
      if (!validId(id)) throw new InputError("保存IDが不正です");
      await checkFolder();
      const boundary = "dashboard_" + crypto.randomUUID();
      const metadata = {
        id,
        name:
          "backup-" + new Date().toISOString().replaceAll(":", "-") + ".json",
        mimeType: "application/json",
        parents: [folder.id],
        appProperties: { backupPurpose: marker, backupTrigger:trigger || "manual" },
      };
      const body =
        "--" +
        boundary +
        "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
        JSON.stringify(metadata) +
        "\r\n--" +
        boundary +
        "\r\nContent-Type: application/json\r\n\r\n" +
        text +
        "\r\n--" +
        boundary +
        "--";
      await api.json("upload/drive/v3/files?uploadType=multipart&fields=id", {
        method: "POST",
        headers: { "Content-Type": "multipart/related; boundary=" + boundary },
        body,
      });
    },
    async get(id) {
      await checkFolder();
      const file = await api.metadata(id);
      requirePrivate(file, api.credential);
      if (
        file.appProperties?.backupPurpose !== marker ||
        file.parents?.length !== 1 ||
        file.parents[0] !== folder.id ||
        file.mimeType !== "application/json" ||
        !/^\d+$/.test(file.size || "") ||
        Number(file.size) > 12 * 1024 * 1024
      )
        throw new InputError("保存したバックアップを確認できません");
      const response = await api.request("drive/v3/files/" + id + "?alt=media");
      return {
        size: Number(file.size),
        async text() {
          const reader = response.body.getReader(),
            chunks = [];
          let size = 0;
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              size += value.byteLength;
              if (size > 12 * 1024 * 1024)
                throw new InputError("バックアップのサイズ上限を超えています");
              chunks.push(value);
            }
          } finally {
            await reader.cancel();
            reader.releaseLock();
          }
          const bytes = new Uint8Array(size);
          let offset = 0;
          for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.length;
          }
          return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        },
      };
    },
  };
}
