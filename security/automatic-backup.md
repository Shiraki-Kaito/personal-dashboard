# 別保管の暗号化自動バックアップ（未有効）

2026-12-01。本人指定RPO12時間/RTO12時間。6時間ごとに既存createBackupの対象を非公開R2へ保存する候補。R2が未有効でAPI code10042を確認。契約・課金・バケット作成・本番反映は行っていない。

## 実装

- `AUTOMATIC_BACKUP_ENABLED=true`、専用非公開`BACKUP_BUCKET`、専用`BACKUP_ENCRYPTION_KEY`（暗号学的乱数32バイトをbase64化）が揃うと実行する。キーはWorker Secretへ、回復用コピーは本人の安全な別保管先へ置く。キーを公開設定・リポジトリ・ログへ入れない。現時点で本番鍵は生成していない。
- AES-256-GCM、毎回ランダム12バイトIV、固定形式をAADで認証。手動バックアップのパスフレーズ方式と別形式。自動処理のため高コストなパスフレーズKDFを毎回走らせない。
- 保存前にキーと暗号文のSHA-256を結果未確認としてDOへ記録。保存後にR2から読戻して一致した時だけ成功とする。応答喪失後は同じキーの読取を再試行し、別コピーを無条件追加しない。成功時刻には内容取得時刻を使用する。
- R2に存在しない/内容不一致の結果未確認は自動再送せず停止。現段階では安全な手動整理手順の確認が必要で、無期限の無人運用は保証しない。
- 毎時Cronで判定。通常は6時間ごと、失敗確認は1時間以上空ける。最大120コピー、最大8MiBの平文（暗号化JSONは12MiB以内）。既存コピーは削除せず上限で停止。標準運転で約30日後に整理が必要。保存期間/削除方針は未確定。
- 専用バケット以外を使わず、r2.dev・カスタム公開ドメイン・CORSは設定しない。アプリからR2へのGET/PUT以外の公開経路を追加しない。同じCloudflareアカウント内の別保管であり、アカウント全体の侵害/喪失対策ではない。
- 対象は既存JSONバックアップと同じ。資格情報・セッション等を含めず、保存層全体の完全複製とは異なる。

## 費用と有効化判断

公式料金確認2026-12-01：Standard無料枠10GB-month、Class A 100万/月、Class B 1000万/月。超過分はそれぞれ$0.015/GB-month、$4.50/100万、$0.36/100万。無料枠はアカウントの他用途と共有され、無料運用を断定しない。

この機能の保存上限の概算は12MiB×120=約1.51GB（十進GB）。正常時は30日で約120回の保存/一覧/読戻し。障害時の再照合は毎時が上限。実測値・請求額・Workers実行料金とは別の見積もり。R2契約の有効化は本人の承認後に行う。

https://developers.cloudflare.com/r2/pricing/
https://developers.cloudflare.com/r2/get-started/
https://developers.cloudflare.com/r2/api/workers/workers-api-reference/

## 復旧

管理画面で暗号化オブジェクトを保護されたローカル保存先へ取得する。鍵の実値をコマンド引数やチャットへ貼らない。Node24.22.3環境のPowerShellで以下を実行する（パスは実際の保護された保存先に置き換える）。出力は平文であり共有フォルダ・公開リポジトリに置かない。

```powershell
$backupRecoverySecret = Read-Host 'バックアップ専用キー' -AsSecureString
$backupRecoveryCredential = [System.Net.NetworkCredential]::new('', $backupRecoverySecret)
$backupRecoveryCredential.Password | node scripts/open-scheduled-backup.mjs 'C:\保護された保存先\encrypted.json' 'C:\保護された保存先\personal-dashboard-backup-restored.json'
Remove-Variable backupRecoveryCredential, backupRecoverySecret
```

ツールはファイルサイズ・復号・バックアップ形式を確認し、既存ファイルを上書きしない。復元APIへの送信や外部サービスへの書込みは行わない。その後、空の本人限定検証先で既存のプレビュー/確認付き復元を行う。現在は模擬R2での暗号化/読戻し/障害試験のみで、実R2保存・実鍵保管・実データ復旧は未確認。
