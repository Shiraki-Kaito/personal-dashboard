# 本人専用Driveへの暗号化自動バックアップ（本番未反映）

2026-12-01：本人指定でR2を不採用。本人専用フォルダの新規作成を承認済み。RPO12時間/RTO12時間、保存間隔6時間。既存のDrive閲覧資格情報を転用しない。

## 認可・保存先

既存Google OAuth ClientとPKCE/state・交換処理を利用し、backup:flow/backup:credentialへ分離する。追加要求はdrive.fileとuserinfo.email。認可開始と戻りは同じ本人セッションに限定し、一度だけ消費する。Google側のverified_emailと不変IDを確認する。再接続・トークン更新は同じGoogle IDに限定し、世代変更・失効・更新応答不明は停止する。既存の他サービス資格情報を読み出さない。

候補版の「接続と設定」→「セキュリティ・障害通知」でバックアップ用Driveを認可し、表示されたGoogleアカウントを確認して「本人専用バックアップフォルダを作成・確認」を押す。マイドライブ直下にpersonal-dashboard-backupsを作る。GoogleのgenerateIdsで先にIDを確保し、永続化してから作成する。結果不明時は同じIDを照合し、新規フォルダを無条件に追加しない。既存フォルダへの任意ID入力は提供しない。

毎回の保存・読戻しでフォルダ/ファイルが本人所有、共有なし、ゴミ箱外、共有ドライブ外、専用識別情報ありと確認する。ファイルの親も専用フォルダ1件に限定。共有設定の変更はアプリから行わない。API確認と本人の共有操作は原子的でなく、直後の共有変更を完全には防げない。

## 保存・復旧の保護

- 有効化にはAUTOMATIC_BACKUP_ENABLED=true、専用認可、作成確認済みフォルダ、BACKUP_ENCRYPTION_KEY（暗号学的乱数32バイトをbase64化したWorker Secret）が必要。R2 bindingは不要。実鍵はまだ生成していない。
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

ツールはファイルサイズ・復号・バックアップ形式を確認し、既存ファイルを上書きしない。復元APIへの送信や外部サービスへの書込みは行わない。その後、空の本人限定検証先で既存のプレビュー/確認付き復元を行う。現在は模擬Driveでの暗号化/読戻し/障害試験のみで、実Drive保存・実鍵保管・実データ復旧は未確認。
