# 本人専用Driveへの暗号化自動バックアップ（本人限定本番で有効）

2026-12-01：本人指定でR2を不採用。本人専用フォルダの新規作成を承認済み。RPO12時間/RTO12時間、保存間隔6時間。既存のDrive閲覧資格情報を転用しない。

## 認可・保存先

既存Google OAuth ClientとPKCE/state・交換処理を利用し、backup:flow/backup:credentialへ分離する。追加要求はdrive.fileとuserinfo.email。認可開始と戻りは同じ本人セッションに限定し、一度だけ消費する。Google側のverified_emailと不変IDを確認する。再接続・トークン更新は同じGoogle IDに限定し、世代変更・失効・更新応答不明は停止する。既存の他サービス資格情報を読み出さない。

本人限定サイトの「接続と設定」→「セキュリティ・障害通知」でバックアップ用Driveを認可し、表示されたGoogleアカウントを確認して「本人専用バックアップフォルダを作成・確認」を押す。マイドライブ直下にpersonal-dashboard-backupsを作る。GoogleのgenerateIdsで先にIDを確保し、永続化してから作成する。結果不明時は同じIDを照合し、新規フォルダを無条件に追加しない。既存フォルダへの任意ID入力は提供しない。

毎回の保存・読戻しでフォルダ/ファイルが本人所有、共有なし、ゴミ箱外、共有ドライブ外、専用識別情報ありと確認する。ファイルの親も専用フォルダ1件に限定。共有設定の変更はアプリから行わない。API確認と本人の共有操作は原子的でなく、直後の共有変更を完全には防げない。

## 保存・復旧の保護

- 有効化にはAUTOMATIC_BACKUP_ENABLED=true、専用認可、作成確認済みフォルダ、BACKUP_ENCRYPTION_KEY（暗号学的乱数32バイトをbase64化したWorker Secret）が必要。R2 bindingは不要。専用鍵は2026-12-01に生成・登録済み。
- AES-256-GCM、ランダム12バイトIV、形式をAADで認証。キーの回復用コピーは本人が安全な別保管先へ持つ。キー/認証情報は暗号化ファイル・ログ・公開設定へ入れない。
- 作成ID・保存先のアカウント/フォルダ・暗号文ハッシュを結果未確認として永続化してからDriveへ送信。返答消失後は同じファイルを読取り照合する。別アカウント・別保存先で結果不明の処理を続けない。ハッシュ一致時だけ成功とし、RPO判定には内容の取得時刻を使う。
- 一覧のページを追い、重複/不完全検索を拒否。最大120ファイル（約30日）、12MiB/コピー。古いバックアップを自動削除せず、上限で停止。保存期間と整理方針は未確定。途中作成に失敗しファイルが存在しない場合も、自動再送で増やさず要確認とする。
- 元ファイルを変更するPATCH/DELETE、権限変更、メール送信はこの連携で使わない。共有された保存先はアプリから共有解除せず停止。
- 独立したGoogle保管だが完全な災害対策ではない。実鍵の回復用保管・外部監視・実復旧確認が必要。バックアップ対象は既存JSON形式と同じで、保存層全体の完全複製ではない。

## 費用・条件

既存GoogleアカウントのDrive容量を使用する。保存上限の概算は12MiB×120=約1.51GB。空き容量と他サービス共有枠を実認可後に確認する。Google One購入・課金の有効化は行わない。API割当と2027-04-01の料金/割当変更は運用時に再確認する。今回、無料運用を保証しない。

公式確認2026-12-01：
https://developers.google.com/workspace/drive/api/guides/api-specific-auth
https://developers.google.com/workspace/drive/api/guides/create-file
https://developers.google.com/workspace/drive/api/guides/manage-sharing
https://developers.google.com/workspace/drive/api/guides/quotas

## 復旧

本人専用Driveフォルダで暗号化JSONを保護されたローカル保存先へ取得する。鍵の実値をコマンド引数やチャットへ貼らない。Node24.22.3環境のPowerShellで以下を実行する（パスは実際の保護された保存先に置き換える）。出力は平文であり共有フォルダ・公開リポジトリに置かない。

```powershell
$backupRecoverySecret = Read-Host 'バックアップ専用キー' -AsSecureString
$backupRecoveryCredential = [System.Net.NetworkCredential]::new('', $backupRecoverySecret)
$backupRecoveryCredential.Password | node scripts/open-scheduled-backup.mjs 'C:\保護された保存先\encrypted.json' 'C:\保護された保存先\personal-dashboard-backup-restored.json'
Remove-Variable backupRecoveryCredential, backupRecoverySecret
```

ツールはファイルサイズ・復号・バックアップ形式を確認し、既存ファイルを上書きしない。復元APIへの送信や外部サービスへの書込みは行わない。その後、空の本人限定検証先で既存のプレビュー/確認付き復元を行う。2026-12-01に実Drive保存・読み戻し・オフラインSQLite復元・再起動照合まで確認。以下の実証範囲と残条件を参照。


## 2026-12-01 実保存・分離復旧・自動保存の有効化

本人の追加認可後、My Drive直下に専用フォルダを作成。02:22:36 JSTの実データをAES-256-GCMで暗号化し、Driveから再取得してSHA-256一致を確認。暗号化ファイル638,144バイトを通常Chromeで取得した（操作ツールのダウンロードイベント待機はタイムアウトしたが、実ファイルの到着と復号を確認）。

外部通信を遮断した独立Miniflare SQLiteへ39記録（Driveファイル254件、メール263件、4アカウント、GitHub自動登録台帳0件）を復元。識別用メタデータ1件を含む40保存記録は再起動後もハッシュ一致。上書き拒否、外部通信0件を確認。本番データは復元・上書きしていない。約1.2秒の値はローカルデータ復元時間であり、本番再構築・Google再認可を含むRTO実証ではない。

手動保存はCron無効時も本人認可・Origin検査後だけ実行可能。1分以内の二重操作を抑止し、結果不明は既存IDの照合を優先する。ダウンロードは最後の照合済みコピーだけを対象とし、保存先・共有状態・サイズ・ハッシュを再検証する。鍵は返さない。

実復元成功後、AUTOMATIC_BACKUP_ENABLED=trueを反映。毎時Cronで6時間経過を判定するため、今回の手動保存からの初回は12月1日09:00 JST予定。その後は成功したCronから6時間ごと。障害・Cron遅延により後ろへずれる。初回の実Cron保存はまだ未確認。

### 鍵と検証コピーの保管

専用鍵はscripts/provision-backup-key.ps1で32バイト生成。Cloudflare Secretへ標準入力で登録し、ローカル控えはCurrentUser DPAPIで暗号化。`.security-tools/backup-private/backup-key.dpapi`は本人だけのACL、Git対象外。復元用SQLiteも同じ保護ディレクトリ内に保持し、バックアップ本文・鍵を出力していない。

DPAPI控えは現在のWindowsアカウント/端末に依存する。端末喪失に備える本人のパスワード管理庫等への別保管は未完了。この状態を完全な災害対策と扱わない。鍵を新しく生成し直すと既存コピーを復号できないため、既存鍵を上書きしない。

復旧検証用のscripts/verify-saved-backup.mjsは暗号鍵を標準入力で受け、暗号化ファイルと新規の保護ディレクトリを引数にする。元データを変更せず、復元・再起動・上書き拒否を実行して件数だけを記録する。識別情報は復元ファイルから検証用に設定するが、実Google認可済みとは扱わない。

残り：120件で停止するため整理方針の確定、空き容量の継続監視、独立した停止監視、通知到達、本番全損からの再構築・再認可・RPO/RTO実訓練。ノート下書き・新形式の進捗報告履歴など、既存総合JSONに含まれない保存領域は各機能の個別バックアップが必要。
