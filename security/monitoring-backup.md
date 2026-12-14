> 現在の運用と確認済み範囲は [日常確認と復旧の手順](../docs/operation-checklist.md) を参照してください。以下の「候補・未反映・未完了」は各記録時点の状態であり、現在の状態とは限りません。

# 監視と暗号化バックアップ（候補版）

2026-11-26。security/strict-20261126に実装。本番未反映。管理者パスキー/セキュリティキーと回復手段は本人から設定完了の申告あり。秘密値や回復コードは取得していない。各管理画面での実認証・回復訓練を独立検証した意味ではない。

## 2026-11-26時点の監視（11月30日の追加は末尾参照）

- API/ログイン経路で5分内の401/403/429が20回、成功GETが300回、5xx/処理例外が5回、Cron/Alarm例外が1回で記録。値は暫定で正常負荷の実測後に調整する。
- 種別・時刻・ランダムID・送信状態のみ。パス、氏名、本文、メールアドレス、IP、外部エラー原文は警告レコードへ入れない。
- 同種は24時間に1件、最大40件、7日で削除。毎時のCronで期限掃除と最大1件の送信を試みるため通知は即時ではない。
- 送信前に結果不明を永続化。応答消失・未知の例外は再送停止。受付前の制限が明示された場合だけ1時間/2時間の待機付きで計3回まで。実行は次のCronとなる。保存失敗は送信しない。
- サービス受付と受信箱への到達は別の状態。成功応答だけで到達確認済みにしない。再起動時も結果不明を無条件再送しない。
- 本人の「接続と設定」で警告/通知設定状態を表示。`GET /api/security`も本人限定、変更・削除APIなし。一般利用者向けの障害注入・試験通知APIなし。
- プロバイダー接続はCloudflareの構造化send_email APIに合わせたコードまで。実バインディング互換性と本番到達は未検証。

### Cloudflare送信方式の阻害要因（Gmail方式への変更前）

本人指定の通知先と試験通知1件の許可は確認済み（実メールアドレスは公開資料に保存しない）。Cloudflare認証済み画面でEmail Sendingは「ゾーンが見つかりません」。本人も使用可能なドメインはない見込みと回答。CLI読み取りは403/401で不可。ブラウザーで未設定を確認したため、認証情報の変更・権限追加はしていない。

現状は`SECURITY_EMAIL`バインディングなし・送信無効。実通知は送信していない。別の送信サービスを利用する場合も、本人の方式選択・条件確認が必要。ChatGPT接続のGmailから代送して、アプリ通知の実証と扱わない。

送信元を準備できた後の手順：
1. 本人が所有する送信元ドメインを指定し、既存メール/DNSへの影響を確認する。
2. Cloudflare Email Serviceの送信元設定・本人宛先の検証を完了する。プラン変更や購入は別の判断事項。
3. このWorkerだけに`SECURITY_EMAIL`のsend_email bindingを追加し、`destination_address`を本人宛て1件に制限する。`SECURITY_ALERT_FROM`/`SECURITY_ALERT_TO`は非公開のWorker設定へ保存する。公開wranglerファイルへ個人メールを入れない。
4. `SECURITY_ALERTS_ENABLED=true`で初めて有効。入力だけでは送信されない。移行時に古いpending警告を確認する。
5. 分離した検証環境の試験イベントで送信し、通知IDを受信箱と照合。サービス受付のみでは完了にしない。検証後は試験環境を停止する。

公式仕様（2026-11-26確認）：検証済み宛先への送信は無料対象だが、送信元ドメインの準備が必要。全体コスト無料の保証ではない。
https://developers.cloudflare.com/email-service/configuration/destination-addresses/
https://developers.cloudflare.com/email-service/configuration/send-bindings/
https://developers.cloudflare.com/email-service/api/send-emails/workers-api/

未監視：クラウド管理者権限変更、費用急増、鍵の不正利用、バックアップ未実施/失敗、Cron自体の停止、保存層停止。アプリ内監視だけではアプリ全停止を検知できない。接続処理が例外を投げずエラーを返す場合も既存取得状況画面での確認が必要。独立した監視/通知が整うまでSEC-16全完了にしない。

## 暗号化バックアップ

設定画面で16文字以上の長いパスフレーズと確認入力を指定して「暗号化して保存」。Web CryptoのAES-256-GCM、毎回異なる96bit IV/128bit salt、PBKDF2-SHA256 600,000回。鍵は非抽出、パスフレーズは通信・ブラウザーStorageへ保存しない。処理後に入力欄を消す。JSメモリの完全消去を保証するものではない。

本文上限8MiB、暗号化JSONファイル上限12MiB。形式・KDF・回数を固定して巨大KDF指定を拒否する。ヘッダー情報はAADで認証する。ユーザー指定パスフレーズの強度・安全な保管は別途必要。紛失時の復号救済はない。暗号化方式の自作はせずWeb Cryptoを使う。

600,000回はOWASPのPBKDF2-SHA256推奨を参考にした初期値。FIPS認証済み実装の保証を意味しない。
https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams

復元はパスフレーズを入力してファイルを選択し、端末内復号後に既存の形式チェック・サーバー側プレビューへ進む。確認して空保存先への復元を実行。既存上書き拒否、資格情報除外、外部APIへ再送しない制御を維持。従来JSONは折りたたんだ「暗号化なし」導線として残す。ノート下書き専用JSON/報告履歴専用JSONには今回の暗号化UIを適用していない。

これは保存ファイルの暗号化であり、実行中のXSS/侵害ブラウザーからの保護ではない。自動バックアップ・保存先・保管期間・RTO/RPO合意は未完了。暗号化ファイルとパスフレーズを同じ共有場所へ保存しない。

## 検証

425件のWeb回帰テスト成功。追加で閾値、時間窓、重複抑制、保存障害、送信結果不明、明示拒否時の待機/上限、秘密混入防止、誤パスフレーズ、改変、8MiB境界を確認。
架空データの作成→暗号化→JSON保存形へ変換→復号→プレビュー→空メモリ保存先への復元→既存上書き拒否を通しで確認。所要628ms（1回、Node24.22.3、実災害RTOではない）。既存Miniflare SQLite再起動試験も成功。
実メール送信、実受信箱到達、通常ブラウザーでの暗号化ダウンロード/復号操作、本番反映は未実施。

GitHub CI: コードcommit 76ba16c、run 45780291351で全段階成功（npm ci/audit/test/build、静的検査、秘密検査、Gitleaks）。
https://github.com/Shiraki-Kaito/personal-dashboard/actions/runs/45780291351


## 2026-11-30 Gmail通知候補の追加（本番未反映）

本人がGmail送信方式を選択。既存のGoogle OAuth Client/PKCE/state/トークン交換を利用し、通知専用のflowとcredentialをDOへ分離した。追加権限はgmail.sendとuserinfo.emailのみ。通知先は非公開の `SECURITY_ALERT_TO` に固定し、Googleの検証済みemailと完全一致するアカウントだけを保存する。クライアントから宛先・件名・本文を受け取るAPIはない。既存のメール取得・Drive資格情報を転用しない。

サーバー設定は `SECURITY_ALERT_PROVIDER=gmail`、`SECURITY_ALERTS_ENABLED=true`、`SECURITY_ALERT_TO=<本人確認済みGmail>`。実アドレスは公開設定・文書へ記載しない。Google Client ID/Secretは既存のWorker Secretsを使用する。「接続と設定」→「セキュリティ・障害通知」から通知用Gmailを認可する。通知先と同じGoogleアカウントを選択する。承認後の「確認用通知を1件送る」は本人API・Origin検査・固定文面・24時間抑制付き。受信箱の通知IDと照合して初めて到達確認済みとする。現時点では実送信・認可とも未実施。

取得専用経路は変更しない。認可解除ボタンは通知専用資格情報だけを消す。Google側で同一OAuth App全体を失効させた場合は他の接続へ影響する。認可トークンはDOの標準暗号化保存下で保持し、画面・バックアップ・通知へ出さない。期限前の更新失敗は再認可まで停止。メール送信のHTTP 429/5xx・応答喪失も成功と扱わず、Gmailの送信パイプラインの結果を断定できないため自動再送しない。

通常通知も複数回呼出しを毎時1件へ制限。検証通知の操作で待機中の通常通知を代わりに送ることはしない。自動登録の戻り値が失敗を表す場合も監視へ記録する。

公式確認（2026-11-30）:
- https://developers.google.com/workspace/gmail/api/auth/scopes （gmail.sendはSensitive、読み取り・削除権限とは別）
- https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send （送信方法）
- https://developers.google.com/workspace/gmail/api/guides/handle-errors （送信制限と応答の遅延）
- https://developers.google.com/workspace/gmail/api/guides/quotas （送信100 quota units、他のクライアントと利用枠を共有。2027-04-01の料金・quota移行も運用前に再確認が必要）
- https://developers.google.com/workspace/guides/quota-pricing （課金付きScaled Tierへ移行・請求アカウント作成は実施しない。アプリ全体の無料運用を断定しない）


## 通知の受信照合

送信用の認可には閲覧権限を追加しない。メール・予定で同じ本人アカウントが接続済みの場合だけ、既存の読み取り権限で本人照合後に固定通知の候補を検索する。検知日と受信日は異なることがある。受信箱と送信済みの両方にあるメールの抜粋で通知ID・検知日時が一致したときだけ受信確認時刻を記録する。メール本文、抜粋、メールIDは監視記録に保存しない。本人が読んだかどうかは別管理。

毎時処理または「セキュリティ・障害通知」の「受信箱を照合する」から1回6通まで確認し、続きは次回に回す。未検出、抜粋不足、アーカイブ、削除、権限不足は未着の証明にならない。結果不明は再送しない。認可更新・本人確認の失敗は通知専用Gmailの接続を確認する。手動照合は1分間隔。通知履歴は7日間、最大40件。
