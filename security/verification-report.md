# 検証記録（候補版）

2026-11-26 JST。基点837ba16、今回のsecurityブランチの差分が対象。本番最新はa0bb5ab8-f10f-47c2-93d3-c8881772a99dのまま。今回は本番変更なし。

- Node24.22.3（公式zip SHA256照合）、Windows PowerShell。
- `npm test`: 全416件成功。架空データ/模擬外部API＋Miniflare SQLiteで正常系・本人/別人/未認証・Origin・スコープ・同時実行・再起動/復元を確認。
- 追加：JSON実バイト上限/宣言値偽装/不正UTF8/配列/遅い受信、試行上限と回復/保存障害、送信元分離/Forwarded偽装、OAuth期限/state/単回使用、アイドル/絶対期限/失効世代、IdP失効/別人/障害/正常再照合、Host由来の異なるorigin拒否、lockdown時ログイン/API拒否、監査の件数/期間/秘密除外。
- `npm run build`: 成功。`node scripts/security-static.mjs`:104ファイル構文＋限定動的実行sink検査成功。専用TS型チェックはJSプロジェクトのためなし。全経路の汚染解析を完了したとはしない。
- `npm audit --json`: 開始時・確定時とも検出0。依存一覧と版/出典は別資料。
- `python scripts/security-scan.py`: 履歴＋現在の対象1082件、限定ルール検出0。Gitleaks8.30.1、全マスクでGit履歴を検査しexit0/検出0。秘密の実値を証拠へ含めない。
- 公開README画像4件を目視。報告画像に実名を検出して現行画像を削除。報告者初期値とテスト実名も架空化。以前のGit履歴は残る。認証秘密漏えいの検出とは区別。
- Windows: 現在のソースを別出力先へコンパイル成功。URL/境界等20項目成功後、`switching away keeps other application active`で失敗。既存Windowsのバイナリ・設定を変更せず、検査も無効化していない。Web検証の成功と混同しない。
- 認証付き動的試験はローカルMiniflareのHTTP試験。実サービスに対する攻撃/負荷試験なし。包括的な独立DAST/SASTは未完了。
- CI設定は公式actionsのSHA固定、contents:read、本番secretなし。リモート実行結果は追記するまで未確認。

## 完了区分

コード：上記の対策を実装。全体要件は未完了。
検証環境：Web416件・ビルド・限定静的/秘密検査成功。Windows失敗1件あり。
本番反映・本番確認：今回候補は未実施。依頼書のリリース停止条件（管理者MFA等）に従う。
ASVS：L1/L2全253行の正式IDと対象判定を収録、個別未検証を残す。L2準拠と表現しない。

## GitHub CIの実測結果

コードcommit 4e5849aを対象に、GitHub Actions run 45775557264は全段階success。npm ci、audit、416件テスト、build、限定静的検査、履歴秘密検査、Gitleaksが成功。
https://github.com/Shiraki-Kaito/personal-dashboard/actions/runs/45775557264

本番へのデプロイ・mainへのマージは実行していない。

## 優先対策の追加（2026-11-26）

監視・通知制御、端末内暗号化バックアップを追加。最終425件成功、build成功。詳細と未確認範囲は[monitoring-backup.md](monitoring-backup.md)。管理者認証は本人から設定完了申告あり。送信元ドメインがなく実通知は未送信。本番未反映を継続。


## 2026-11-30 無人運用・通知の追加候補

- 専用GitHub OAuth認可を画面セッションから分離。offline_accessで期限付きtokenを更新する。本人ID・scope・期限・認可世代を検証し、更新応答消失時は永続的に停止して再認可を要求する。無期限tokenやCLI tokenへの切替なし。
- 100件より後の候補を巡回。新規候補が多いときも一覧外の結果不明記録へ照合枠を確保する。GitHubの既存内容を勝手に上書きしない。
- Gmail通知専用接続、固定宛先、本人email照合、CSRF検査、二重送信防止を追加。Google認可・送信到達は未確認。詳細はmonitoring-backup.md。
- GitHub ActionsのCodeQL security-extended初回解析が完了。run 46371504456。検出1件はtest/agenda-backup.test.jsの未エスケープhostname正規表現（本番認可経路ではない）。URL.originの完全一致へ修正し再解析する。隠蔽・除外はしていない。
- c77dfe9のsecurity-checksはrun 46371504412で成功（依存監査、全テスト、build、限定静的検査、秘密検査、Gitleaks）。以降の通知追加について最終CIを別途記録する。
- 初回独立SASTはJavaScript/TypeScriptが対象。C#や設定全体の安全性を保証しない。認証付きDAST、ASVS個別証拠の残行、実バックアップ復旧、通知到達、費用監視等を完了扱いにしない。
- 本番反映・実トークン更新・実Cronは未実施。既存本番の安全認定や、厳格版の公開停止条件の解除ではない。


### 独立した動的検査の追加

ZAP公式stableコンテナをdigest固定し、GitHub CIの127.0.0.1だけを対象にpassive baselineを実行。src/publicの実コードをMiniflareで動かし、外部APIは全て架空応答・不明な通信は503にする。検査用の本人CookieはNode側だけで保持し、実資格情報は使わない。fixtureサーバーはscripts/に分離し、SECURITY_FIXTURE_ONLY=1を要求、127.0.0.1固定、Host照合、/auth/経路を遮断する。Worker/公開assetsの依存グラフには含めない。この認証済み画面のpassive検査は、実OAuthや能動攻撃・全画面操作を網羅したDASTの代替ではない。

初回run 46374089413は63 rules PASS・5種類WARNで失敗。Permissions-PolicyとCOEP不足は実コードに追加し、COOPもsame-originへ設定。既存CSPにより資産は同一origin、OAuthは同じウィンドウで遷移する構成を確認した。Workerテストでヘッダー値を検証。

3種類はsecurity/zap-baseline.confでINFOとして報告に残す（検査の無効化/IGNOREなし）。10049は機密画面のno-storeを検出したもので保護を維持。10109はSPAであり従来spiderが全操作を網羅しないという情報。10202はHTMLにhidden CSRF tokenがないことを検出。状態変更は本人Cookie、固定origin、POSTのOrigin完全一致、APIのJSON本文に制限し、Originなし/空/null/別origin/紛らわしい後方ドメインを実HTTPテストで拒否。OAuthはstate/PKCEとセッション照合。CORSやフォーム・GET更新を追加する場合は判定を再評価する。

公式根拠:
https://www.zaproxy.org/docs/docker/baseline-scan/
https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html
https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Embedder-Policy

通常Chromeの架空データ画面で暗号化JSONのダウンロードを実施し、Downloads内の603バイトの実ファイルを確認した。ブラウザーからの復元ファイル選択は拡張のfile URL権限がなく停止。権限は勝手に拡大せず、UI復元完了とは扱わない。ダウンロード開始の表示だけで保存完了とはせず、ファイル存在を別途確認した。実データや本番の復旧訓練ではない。

追加確認：通常Chromeが保存した架空データの暗号化JSONをNodeの同じWeb Crypto実装で復号し、バックアップ形式のJSONに戻ることを確認。ブラウザーのファイル選択・復元完了や実データのRTO/RPO確認の代替とはしない。

### 最終CI結果（コード6b663df）

- security-checks 46375924398: success。回帰テスト、ビルド、限定静的検査、npm audit、秘密検査、Gitleaksを実行。npm audit検出0。
- CodeQL security-extended 46375924218: success。先のURL正規表現の指摘は修正済み、ブランチの未解決アラート0件を確認。
- ZAP 46375924374: success。PASS65、FAIL0、WARN0、INFO3、IGNORE0。検査設定書式エラーのrun 46375284561は未実行失敗として残し、3列タブ形式へ修正して再実行した。fixtureのpassive検査の範囲を超えて安全性を保証しない。
- 本番デプロイ、Google通知用認可、通知到達、GitHub専用認可/実更新/Cronは未実施。重要な通知と復旧手順等が未確認のため、厳格版依頼書「公開を止める条件」に従って停止。本人が認可できる新版の本番画面はまだ存在しない。
- 次の段階は、残るASVS証拠・復旧手順/保管方針・費用/停止監視を整え、本人限定の認可・実到達検証へ進めること。実認可なしで長期無人運用可能とは報告しない。

## 2026-12-01 自動登録のバックアップ範囲補完

version3で自動登録設定・登録台帳を追加。資格情報を読み出さず、既存の8MiB上限と暗号化保存導線を利用する。復元時は停止し、確認済み項目も再照合待ちへ戻す。登録先・ID・型・件数・重複を検証し、既存保存先は上書きしない。旧version1/2の読取は維持する。

追加試験：架空データの暗号化→JSON化→復号→プレビュー→復元、資格情報の除外、停止状態、確認済み履歴の再照合化、正本に項目がなくてもmutationを送らないこと、別Project/重複/不正ID/1001件拒否、旧version2互換を確認。

ローカル全453件成功。Workersの実HTTP認証・SQLite再起動試験も成功。ビルド成功、限定静的検査115ファイル成功、秘密検査1200対象・検出0。初回はテストのモジュール一覧追加漏れと旧バージョン期待値で失敗し、修正後に再実行した。GitHubの元資料・本番保存データへ変更なし。本番への反映、実データの復旧/RTO/RPO、通知認可・到達、実Cronは引き続き未確認。


## 2026-12-01 12時間の復旧目標

本人がRPO12時間・障害発生からのRTO12時間を指定。候補版で毎時のPITR復旧地点確認、最終試行/成功の分離、12時間境界・時計逆行・未確認の警告表示を追加。確認失敗は最後の成功地点を維持し、定期処理失敗として通知キューへ記録する。ロックダウン中はDOの定期処理入口でも停止する。自動巻戻し・認証情報の出力・有料契約の追加は行わない。

全457件成功。追加試験は毎時制限、12時間直前/境界、時計逆行、失敗時保持、外部エラー原文の除外、PITR非対応の拒否表示。ビルド成功、限定静的116ファイル成功、秘密検査1213対象/0件。Cloudflareの実PITR、通知到達、別保管バックアップは未確認。本番未反映、RPO/RTOの達成を保証しない。


## 2026-12-01 本人専用Driveバックアップへの変更

本人の指定に従いR2を不採用。アプリ作成ファイルを扱うdrive.fileとuserinfo.emailを専用flow/credentialで取得する候補を実装。本人がGoogleアカウントを選び、画面で専用フォルダ作成を実行する。新規フォルダ方式は本人承認済み。既存のチーム資料の資格情報・共有設定は変更しない。

保存前に本人所有/共有なし/ゴミ箱外/共有ドライブ外と専用識別を照合し、generateIdsで確保したIDを先に保存してから作成する。結果不明では同じIDの読取だけを再試行する。設定した保存先のアカウント/フォルダと不一致なら停止。旧R2 bindingの利用経路は削除し、課金を有効化しない。

全468件ローカル成功。専用認可の単回性・セッション不一致・別アカウント更新拒否、共有/別所有者/共有ドライブ拒否、複数ページと重複拒否、暗号化作成→復号→空保存先への実データ構造の復元、復元後停止/台帳再照合、作成応答喪失と読取障害後の重複なしを模擬Driveで確認。未認証API401・別Origin403もWorker経由で確認。ビルド・限定静的120ファイル・秘密検査1234対象0件成功（その後の文書更新と小修正はCIで再検証）。

実Google認可・専用フォルダ作成・鍵保管・実Drive保存/復元・本番Cron・本番反映は未実施。Googleの共有変更とAPI照合は原子的でなく、外部変更との競合を完全防止とはしない。RPO/RTOの達成は未実証。公開停止条件を未確認のまま解除しない。


## 2026-12-01 本人承認による限定検証版の本番反映

本人から「自動バックアップは無効のまま本人限定サイトへ検証用として反映し、実保存・復旧確認後に定期保存を有効化する」と明示承認を受領。厳格版全体の完了や未確認項目の解除とは区別する。

コード6a26e58を`wrangler deploy --keep-vars --var AUTOMATIC_BACKUP_ENABLED:false`で既存personal-dashboardだけへ反映。既存設定を維持。Version ID:16d0621b-3726-4bea-b541-4ebc326a241d。https://personal-dashboard.kait0.workers.dev/

未認証の/api/security・/api/backup・/api/automationはいずれも401/no-store。通常ChromeでGitHub本人ログイン後に設定画面を開き、「別保管バックアップ：未有効」「バックアップ用Google：未接続」を実画面で確認。Googleの追加認可アカウント選択まで開いた。本人による認可待ち。実Google保存・復旧・定期保存の有効化は未実施。復号キーも未設定。秘密値やCookieは記録しない。


## 2026-12-01 実Driveバックアップの復旧検証

本人認可後に専用フォルダを作成し、専用32バイト鍵を秘密値非表示で登録。手動保存経路を追加し、自動保存falseでVersion e2e6c980-56a8-4e28-a326-d44696a80a07へ反映。実Driveへ暗号化保存・再読込ハッシュ一致、通常ブラウザーで暗号文取得、独立SQLiteへ実39記録を復元。再起動後40記録（識別メタデータ1件を含む）一致、二重復元拒否、外部通信0件。本番の原本・保存情報は上書きしない。

全470テスト成功、追加の本人認可/Origin検査と復旧CLIの関連8テストも成功。ビルド、限定静的解析121ファイル、秘密パターン1246対象0件、Gitleaks8.30.1履歴検査成功。Windows PowerShell経由の最初のGitleaksスクリプト起動は実行ポリシーに拒否されたが、現在のPowerShellで通常実行し成功。ポリシー変更はしていない。

実保存・分離復元の成功を条件として本人指定の6時間自動保存を有効化。Version 05a7a0cc-9091-4d41-b8cb-5c88f60c88eb。本人画面でも未有効表示が消え、保存成功時刻を確認。初回実Cron・通知到達・端末外の鍵別保管・本番再構築RTOは未確認。詳細はautomatic-backup.md。厳格版全体の完了とは扱わない。


最終説明修正を含むコードa24ad9cをVersion 8638f497-e0c9-4768-92a5-efe503f44f52へ反映。実本番POST saveBackupNow / downloadBackupの未認証アクセスはともに401/no-store。通常Chromeの設定画面で保存成功・自動有効を確認。PCの鍵/復元先ディレクトリはACL継承無効・明示許可1件（本人）のみ、Git除外を確認。


コードa24ad9cのGitHub CIも完了：security-checks 46473616120、CodeQL 46473616023、ZAP synthetic authenticated baseline 46473615825はいずれもsuccess。ZAPは架空データの認証付きbaselineであり、本番の能動的全面診断ではない。通知到達・初回6時間Cronをこの結果で代替しない。


## 2026-12-01 実Cron保存と端末外の鍵保管手順

本人が初回1回のみ次の毎時Cronへの前倒しを選択。消費済みIDを永続化するBACKUP_CRON_PROBE_IDを追加し、初回前倒し/通常Cron/手動の起動元を区別する。通常処理の秒単位の揺れで6時間後の保存が7時間後へずれる不具合を修正し、実際の内容取得時刻によるRPO判定は維持した。コードecf4c14、全474件成功、ビルド・限定静的122ファイル・秘密パターン1269対象0件成功。CI security-checks 46477215070 / CodeQL 46477215129 / 模擬認証付きZAP baseline 46477215127はいずれもsuccess。

本番Version 0061e347-2f3b-4d9d-bc07-03fb6bdcf6f5で実Cronを確認。接続待機のtailは時間内にイベントを観測できず終了したため、Cloudflareイベント受信の直接証拠には使わない。本人専用APIの画面表示では最終成功09:00:49 JST、起動元cron、error=null、pending=false。次回予定15:00 JSTを確認した。本人のGoogle Drive画面では手動02:22:37、初回03:00:52、通常09:00:51の3ファイルを確認。3時分は存在確認までで、直接ダウンロード・復号は未確認。Chromeのダウンロード管理ページへの移動はブラウザーのURLポリシーにより拒否され、回避していない。

アプリの本人限定操作で9時分の暗号文642,284バイトを再取得し、独立SQLiteへ復元。39記録（Driveファイル256件・メール264件・4アカウント・自動登録台帳0件）+検証用識別情報1件を保存し、再起動後のハッシュ一致・二重復元拒否・外部通信0件を確認。復旧元は変更なし。ローカルMiniflareはRPC stub解放の警告を2件出したが、処理終了0・保存/再起動照合は成功。アプリ全体の本番再構築RTOは未検証。

実Cron成功後、初回指定をdisabledに戻してVersion 5b11d297-961c-4f25-8181-a89db4395104へ反映。AUTOMATIC_BACKUP_ENABLED=trueと毎時Cronを維持する。HTTP手動起動を実Cron成功として扱っていない。

本人がパスワード管理アプリを持っていないため、パスフレーズ暗号化JSONをUSB等へ持ち出すツールとbackup-key-custody.mdを追加。既存の暗号処理を利用し、鍵/パスフレーズは非表示入力とプロセス標準入力だけで処理する。暗号化した鍵ファイルの作成・読戻し一致・上書き拒否・誤パスフレーズ/改変拒否・DPAPIなしの復号を架空データで確認。PowerShellラッパーは構文検査済み。本人による実パスフレーズ入力・実鍵の書き出し・端末外転送・別端末確認は未完了。実鍵のローテーションや平文ファイル化はしていない。
