# Android から Mac に接続する

MacのローカルWebサーバーとtachie-motion用**8443番のTailscale Serve**を同じコマンドで管理します。既存のVoiceger Editor用443番の設定には触れず、Funnelや常駐・自動起動は行いません。これはD20の「使うときだけ起動」の運用です。

**最初の1回だけ**、リポジトリの`.venv`にPython依存と`frontend/node_modules`が用意されている必要があります。下記を1つのMac/Termiusセッションから実行します（作業ツリーがdirtyでもGitを変更しません）。

```sh
cd "$HOME/Code/tachie-motion"
.venv/bin/python scripts/run_android_web.py
```

このコマンドは、実行中のcheckout HEAD確認→現在のフロントエンドをViteで再ビルド→8765番のローカルヘルスチェック→8443番のServe起動（既に**正確な同一ルートがある場合は再利用**）→tailnet HTTPSで`/api/health`へ接続、という順番です。**両方のヘルスチェックに成功した場合にだけ**`ANDROID_READY: https://...:8443/`を表示します。Android上での実際のブラウザ操作がPASSしたという意味ではありません。

前提条件の不足・8765番のポート競合・8443番の他アプリ宛て転送・Funnel設定がある場合は`BLOCKED:`で停止します。ほかのプロセスをkillせず、既存の443番や8443番の設定をリセットしません。Macの`tailscale status --json`から正規のtailnetホストを取得するため、Originを手入力する必要はありません。

停止する場合は**その同じTermiusセッションでCtrl+C**を押します。このコマンドが起動したローカルWebと8443番Serveのみを停止し、以前から存在するServeはそのまま残します。Termiusを終了すると接続も停止します。動かし続けるための常駐サービスや`--bg`は標準では使用しません。

以前の2セッション手動起動手順は、起動スクリプトが使えない環境のための**代替手順**として下に記録しています。

## Android / TermiusからTailscale Serveでアクセスする（任意）

既存の443番で別アプリ（例：Voiceger Editor）が動作している場合、**その設定は変更しません**。tachie-motion専用にHTTPS **8443番**を使います。サーバー自身は127.0.0.1:8765のままで、Tailscale Serveがtailnet内のHTTPS要求だけを転送します。MacのSSHターミナルを2セッション使用し、両方とも**使うときだけ**起動します。

Termius セッションA（Webサーバー）：次のURLは自分のTailscaleマシンのFQDNに置き換えてください。末尾`/`は付けません。

```sh
cd "$HOME/Code/tachie-motion"
source .venv/bin/activate
TACHIE_TAILSCALE_ORIGIN="https://my-mac.my-tailnet.ts.net:8443" tachie-web
```

Termius セッションB（Tailscale Serve）：**8443番が未使用であることを`tailscale serve status`で確認した後**に起動します。

```sh
cd "$HOME/Code/tachie-motion"
tailscale serve --https=8443 8765
```

スマホ（同じtailnetに参加済み）のChromeで`https://my-mac.my-tailnet.ts.net:8443/`を開きます（実際のFQDNに置換）。**終了時はセッションBのServeとセッションAのWebサーバーをそれぞれ`Ctrl+C`で停止**します。Serveを`--bg`で常駐させる必要はありません。既存443番のServe設定は操作しません。

`TACHIE_TAILSCALE_ORIGIN`は指定した`https://...ts.net:8443`のHostとブラウザOriginだけを追加許可するオプションです。**未指定時は従来どおりlocalhost限定**で、任意の外部Originは拒否します。これは公開インターネット向けの認証機構ではありません。tailnetの参加者・共有設定には注意してください。接続やPOSTが失敗した場合、Host/Originの制限を解除せず、FQDN・8443番・Serveの状態を確認してください。
