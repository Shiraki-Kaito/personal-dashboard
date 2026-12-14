import { registrationPreview } from "./kit-registration-preview.mjs";

const labels = {
  candidate: "登録候補（この機能からは未送信）",
  submitted: "提出済み・登録対象外",
  "collection-unverified": "取得状況を確認するまで候補判定を停止",
  "outside-latest-scope": "今回の取得範囲では未確認",
  "deadline-in-title": "課題名の期限指定を確認",
  "deadline-passed": "締切超過・現在の提出状況を確認",
};
const escape = (text) =>
  String(text ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

// 表示だけを組み立てる。記録の破損時は候補を出さず他の復旧案内を残す。
export function renderRegistrationPreview(state, job, now) {
  let preview;
  try {
    preview = registrationPreview(state, job, now);
  } catch {
    return '<section aria-label="登録候補の確認"><h2>登録候補の確認</h2><p>記録の形式を確認できないため、候補判定を停止しています。送信・登録は行いません。</p></section>';
  }
  const groups = Object.entries(labels)
    .map(([reason, label]) => {
      const rows = preview.rows.filter((row) => row.reason === reason);
      if (!rows.length) return "";
      return `<details><summary>${label}（${rows.length}件）</summary><ul>${rows
        .map(({ id }) => {
          const row = state.items[id].row;
          return `<li><strong>${escape(row.title)}</strong> — ${escape(row.course)}<br>理由：${label}<br>提出受付終了：${escape(row.deadline)} ／ ${escape(row.status)}</li>`;
        })
        .join("")}</ul></details>`;
    })
    .join("");
  return `<section aria-label="登録候補の確認"><h2>登録候補の確認</h2><p>ローカルでの事前判定です。GitHubへの送信・登録は無効です。GitHub上の既存タスクとの照合は未実施です。各分類は締切が近い順です。</p>${preview.blockedReasons.length ? `<ul>${preview.blockedReasons.map((reason) => `<li>${escape(reason)}</li>`).join("")}</ul>` : ""}<p>登録候補 ${preview.counts.candidate || 0}件 ／ ID確認待ち ${preview.pendingIdentityCount}件。ID確認待ちの内容は「自己点検の確認状況」で確認できます。</p>${groups || "<p>判定対象の課題はありません。</p>"}</section>`;
}
