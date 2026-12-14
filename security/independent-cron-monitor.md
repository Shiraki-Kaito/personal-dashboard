# Cloudflareから独立したCron停止検知

## 構成（2026-12-10）

- 専用の非公開リポジトリ `Shiraki-Kaito/personal-dashboard-monitor` のGitHub Actionsが毎時17分に監視する。アプリのCron、DO Alarm、PC起動に依存しない。
- `/api/cron-watchdog` は専用のランダム256bitキーをAuthorizationヘッダーで検証し、`healthy` の真偽だけを返す。メール・課題・氏名・内部時刻を返さない。URLパラメーターやPOSTは拒否。キー未設定は404、未認可は401、未完走・150分超・未来時刻は503。
- `runScheduled` 全体が例外なく完走した場合だけ成功時刻を保存する。失敗時は前回成功を保持。Alarm・手動取得・監視APIの呼び出しでは時刻を更新しない。
- サービス単位で捕捉された障害や未対応資料は既存の内部監視の責務。完走記録は「すべての外部サービスが正常」の保証ではない。
- 150分は毎時処理2回分と遅延30分を見込む暫定値。監視自体が毎時のため、最後の完走から通常150〜210分で検知する。GitHubのスケジュール遅延を含めた上限保証はない。
- 外部チェックは20秒タイムアウト、リダイレクト禁止、応答128byte上限。200かつ正しい固定スキーマのみ正常。認証失効・DNS/通信失敗・アプリ全停止もジョブ失敗にする。外部応答や例外原文をログへ出さない。
- 通知はGitHubのActions失敗通知を使用。CloudflareのGmail送信処理は利用しない。既存のGitHubメール・Web通知が有効であることを画面で確認。送信先設定は変更していない。

## 費用と限界

- GitHub Free、Actions追加予算$0・Usage blockedを本人の設定画面で確認。支払情報・プラン・予算は変更していない。無料枠超過時は監視も停止する。
- 月最大744回、ジョブ上限2分（理論上最大1,488分）。通常は数十秒で、実利用量は他の非公開リポジトリと共有。無料枠内を将来にわたり保証しない。artifact/cacheは保存しない。
- GitHub自体の停止、Actions無効化、無料枠不足、GitHub通知設定変更はこの監視だけでは検知できない。監視の無停止保証ではない。
- 公式仕様: https://docs.github.com/en/actions/concepts/billing-and-usage 、https://docs.github.com/en/billing/concepts/product-billing/github-actions 、https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows 、https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs

## 運用・鍵交換

- 監視履歴: https://github.com/Shiraki-Kaito/personal-dashboard-monitor/actions/workflows/watchdog.yml
- 失敗通知からジョブへ移動し、Cloudflareの稼働状況、Cron設定、本人サイトの取得状況を確認。監視が正常でも個別サービス障害は本人サイトで確認する。
- 専用キーはWorker Secretと監視リポジトリのActions Secret `CRON_WATCHDOG_KEY` のみに保存。既存ghやGoogleトークンを転用しない。交換時は安全なプロセス内で新しい32byte乱数を生成し、両方のSecretへ標準入力で登録する。値を引数・履歴・ファイル・ログへ出さない。
- 停止する場合は監視リポジトリのworkflowを無効化する。アプリ本体のCronを削除して試験しない。

## 検証証拠

- 正常応答、150分境界、未来時刻、初回未完走、例外時の前回成功保持、認証拒否、変更拒否、監視キーで本人データAPIへアクセス不可、通信失敗、不正応答を検証。全634テスト・build・静的検査167ファイル・秘密検査1578件/検出0。
- 初回全体テストはMiniflareの明示モジュール一覧への追加漏れで失敗。設定を修正して全体再実行で合格。
- 本番コード版 `bb804215-174e-471e-adf1-1965467c33ae` へ反映。その後専用Secretを設定。監視キーで `/api/state` は401、新規完走記録がまだない監視APIは503。
- 外部の実ジョブ https://github.com/Shiraki-Kaito/personal-dashboard-monitor/actions/runs/48467542128 は12:51 JSTに上記503を検知して失敗。通知メールのINBOX到達を読み取り確認し、既読変更はしていない。これは初回未完走状態での実通知試験であり、実Cronを故意に止めた試験ではない。
- 新版の初回実Cron後の正常復帰、およびGitHubのschedule起動はこの時点で未確認。
- KIT保留6件、Slack/DevHub保留、KITの対象2種類・登録内容は変更していない。

## 2026-12-10 13:21 正常復帰の実確認

13:21:47 JST、既存Secretを使った読み取り専用の手動Actions実行 `48471356272` がsuccess。監視APIは本番Cronの完走を正常判定した。初回未完走時のfailureからの復帰は確認済み。これは `workflow_dispatch` であり、schedule起動の証明ではない。

13:21時点では13:17予定のscheduleイベントが履歴に現れていない。ワークフローはactive、既定ブランチのcron設定は `17 * * * *`。料金・予算・監視閾値・Secretは変更せず、定期イベントの実起動は引き続き確認する。本番のバックアップ対応版 `60edde25-91ce-4378-b2d5-41fcd2a64bf0` にも監視機能は維持されている。

## 2026-12-10 14:30 定期起動の再確認

履歴は既存のworkflow_dispatch 2件のみで、event=scheduleは未出現。workflow active、main、毎時17分、非archiveをAPIで再確認。GitHub公式状態 https://www.githubstatus.com/ はActions Operational・12月10日の障害報告なし。原因を断定せず、定期起動の証明は引き続き未完了。設定・料金・Secretは変更せず15:30に再確認する。

## 2026-12-10 15:30 再確認

event=schedule は引き続き0件。手動実行2件のみで前回から変化なし。APIでworkflow activeと毎時17分の定義を再確認した。段階1は未合格のため次段階へ進めず、16:30へ同じ確認予約を更新する。料金・Secret・本番データは変更していない。別件lifeは本人認可と本番の0件取得まで確認済みで、試験Issue作成の本人確認待ち。


## 2026-12-10 16:36 再確認

GitHub APIへの履歴照会は通信タイムアウト。認証なしの接続試験もタイムアウトし、履歴再照会も失敗した。workflowファイルの読み取り1回だけは成功し、毎時17分の定義を確認できた。このためscheduleの有無・成否は今回判定不能（0件とは断定しない）。本番Cron停止の証拠ではない。段階1を合格にせず、17:30へ同じ予約を更新した。設定・予算・Secret・本番データは変更していない。

別件lifeは本人の指示に従い既存16タスクをIssueへ移行済みで、旧記録の試験Issue確認待ちは現在の状態ではない。

## 2026-12-10 18:57 再確認

PCからGitHubへの通信は復旧。履歴は既存の手動2件のみで、schedule実行は引き続き0件。main・非archive・非disabled、workflow active、Actions enabled、毎時17分を読み取り確認。公式 https://www.githubstatus.com/ はActions Operational、当日の障害掲載なし。未起動の原因は未特定。段階1は未合格のまま、20:05に再確認する。予算・秘密値・本番データは変更していない。

## 2026-12-10 20:05 再確認

event=scheduleを指定したリポジトリ全体のAPIでもtotal_count=0。workflowはactive。定義の最終更新は本人による12:51:28 JSTのcommit b225c58d82891ba1c6f5e54cb6e95a386a8a166dで、手動成功後に定義が変わった形跡はない。定期起動の原因は未特定。段階1を合格扱いにせず、21:30へ再確認を予約。段階2以降は着手していない。料金・秘密値・本番データは変更なし。

## 2026-12-10 21:33 再確認

schedule全履歴は0件、workflow active。既存の手動2件から変化なし。段階1は未合格のまま、次の確認を22:30に更新。段階2以降・料金・Secret・本番データは変更していない。

## 2026-12-10 22:30 再確認

履歴は手動2件のみ、workflow activeで前回から変化なし。定期起動の未確認を継続し、次段階へ進まない。次の確認を12/11 09:00 JSTに更新。無意味な夜間の同一照会を減らし、履歴は次回まとめて照合する。設定・予算・秘密値・本番データは変更なし。

## 2026-12-12 15:12 実schedule成功を確認

実scheduleは3件成功：48631839673（12/11 04:45 JST）、48762360810（12/11 19:18 JST）、48929687943（12/12 13:15 JST）。最新runのcheckジョブと本番監視ステップもsuccess。関連5テストを再実行して全合格。段階1の定義済み合格条件は満たした。

重要な残リスク：観測できた起動間隔は約14時間33分、約17時間57分で毎時ではない。通常150〜210分での停止検知をこの実測から保証できない。原因未特定のため独立監視の運用信頼性は未解決。APIでの手動成功を定期成功へ読み替えてはいない。

段階2は実コピー再取得が未完了。ブラウザーは本人操作を検知したため干渉を避け停止。ローカルの架空データ検証を先行し、本番サイトを本人が開いてから保存状況・暗号文再取得を継続する。実認証の抽出や転用、本番復元は行っていない。

## Windows での補助起動（2026-12-14）

GitHub 側の起動が大幅に遅れたため、本人のログオン中は Windows タスク PersonalDashboard-Watchdog-Fallback も毎時履歴を確認する。既存の専用ワークフローが90分以上動いておらず、直近5件に進行中の処理がない場合だけ workflow_dispatch で起動する。取得失敗時は起動せず終了コード1を返す。監視キーは PC に追加しない。

Node 24.22.3 以上の24系と GitHub CLI の認証がある状態で scripts/install-watchdog-fallback.ps1 -NodePath (Get-Command node.exe).Source を一度実行。停止には Disable-ScheduledTask -TaskName PersonalDashboard-Watchdog-Fallback を使う。PC 休止中、CLI 認証切れ、Actions 停止中は補えない。履歴確認と起動の間に定期処理が始まると二重に監視する可能性がある。監視は読み取りのみ。従来の利用分に加え補助起動分も共有枠を消費する。追加予算は変更しない。

補助タスクから監視成功を確認し、直後の再実行は抑止された。GitHub 自体のスケジュール遅延が解消したことを意味しない。


## Cron が止まったときの補助通知

既存の Durable Object の Alarm 予約に、最終完走から150分を超える時点を加える。先に期限を迎える作業を優先する。未完走が続く場合は1時間ごとに判定し、同種通知の24時間抑止、結果不明の自動再送停止を維持する。完走時刻は通常の Cron だけが更新する。取得状況の「セキュリティ・障害通知」で判定予定と最終完走を確認する。

PC のログオンは不要。Cloudflare・保存層・Gmail が同時に停止した場合に備え、別系統の GitHub Actions も維持する。Alarm の遅延・同時障害を含む到達期限は保証しない。ロックダウン中は実行しない。
