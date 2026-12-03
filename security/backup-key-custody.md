# 暗号鍵の端末外保管

パスワード管理アプリは必須ではありません。専用鍵をパスフレーズで暗号化したJSONにし、USB等へ保管できます。既存のCloudflare鍵は変更・再生成しません。実値をチャット、画面出力、平文ファイル、クリップボードへ出さない手順です。

## 現在の控えとの違い

`.security-tools/backup-private/backup-key.dpapi`は現在のWindowsユーザーで保護されています。そのファイルだけをUSBへコピーしても、別端末での回復手段としては不十分です。端末外用ファイルは別のパスフレーズを使うAES-256-GCM / PBKDF2-SHA256 600,000回で暗号化します。既存の手動バックアップ用暗号処理を再利用します。

Microsoft公式：
https://learn.microsoft.com/en-us/dotnet/standard/security/how-to-use-data-protection

## 本人が行う作成操作

1. USBを用意する。共有フォルダ・チームのDrive・公開GitHubへ置かない。
2. 回復用の長い推測困難なパスフレーズを決める。最低16文字、既存パスワードを使い回さない。紙など別の場所にも控え、USBと一緒に保管しない。パスフレーズを失うとこの鍵ファイルを復号できない。
3. PowerShellで次を実行する。Node 24.22.3以降の24系が必要。このPCで導入済みの修正版を使う場合は下記PATHを設定する。

```powershell
Set-Location "$env:USERPROFILE\Documents\ChatGPT\開発\personal-dashboard"
$env:PATH = "$env:USERPROFILE\Documents\Codex\2026-11-11\cloudflare-github-pc-cli-cloudflare-api\outputs\personal-dashboard\.security-tools\node-v24.22.3-win-x64;" + $env:PATH
& .\scripts\portable-backup-key.ps1 -Action export -File '.security-tools\backup-private\personal-dashboard-recovery-key.json'
```

4. パスフレーズを2回入力する（入力内容は非表示）。成功メッセージを確認する。既存ファイルは上書きしない。鍵の生成スクリプトを再実行しない。
5. 作成された `personal-dashboard-recovery-key.json` をUSBへコピーする。これは暗号化済みだが、公開してよいファイルではない。USBを外し、PCと別の安全な場所へ保管する前に、次の確認を行う。

## USB上のコピーから確認する

本人サイトの「接続と設定」→「セキュリティ・障害通知」→「保存済み暗号化ファイルを取得」でバックアップを取得する。次の`E:`は実際のUSBのドライブ文字に、ダウンロード名は実際の名前に置き換える。

```powershell
& .\scripts\portable-backup-key.ps1 -Action verify `
  -File 'E:\personal-dashboard-recovery-key.json' `
  -BackupFile "$env:USERPROFILE\Downloads\personal-dashboard-scheduled-backup.json"
```

パスフレーズを1回入力し、「指定バックアップの復号と形式確認に成功」を確認する。verifyはDPAPI控えを読まず、USBの鍵ファイルだけで復号する。バックアップの平文は保存・表示しない。これは鍵の利用可能性の確認で、アプリ全体の本番復旧ではない。

端末全損にも備えるには、別端末で同じverifyを行い、USBと紙の控えを読めることまで確認する。Nodeとリポジトリは公式配布/本人リポジトリから準備する。秘密ファイルをリポジトリへ追加しない。

## USBがない場合

本人専用の別のクラウド保管先へ「暗号化済み鍵ファイル」だけを置く方法もあるが、保存先は本人が選択する。パスフレーズは同じフォルダ/アカウントに置かない。バックアップ本体と同じGoogleアカウントだけに保存すると、そのアカウントを失った場合は両方を失うため、独立した回復手段にならない。アプリから勝手にアップロードしない。

## 確認状況

Windows PowerShell 5.1にも対応するため、`portable-backup-key.ps1`はUTF-8 BOM付きで保存する。Nodeへ渡す標準入力もUTF-8を明示し、日本語パスフレーズの文字化けを防ぐ。終了時には元の文字コード設定へ戻す。架空鍵を使った5.1での作成・照合と、Nodeでの独立した復号を回帰テストに追加した。

架空鍵による作成・再読込・既存ファイルの上書き拒否・パスフレーズ相違/改変拒否・DPAPIなしのバックアップ復号を自動テスト済み。

2026-12-02、本人がUSBへ暗号化鍵を保存し、実Cronバックアップに対するverifyの「復号と形式確認に成功」の表示を報告した。これは本人の実行結果による確認で、パスフレーズや復号内容は収集していない。USB鍵による実バックアップ復号は確認済み。USBの取り外し・別場所保管、パスフレーズの独立保管、別端末での確認、アプリ全体の復旧は未確認。
