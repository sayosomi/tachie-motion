# CLI と検証用コマンド

[初回セットアップ](../README.md)を済ませ、素材名とレイヤー番号を手元のものに置き換えてください。

| 機能 | 実装状況と入口 |
| --- | --- |
| PSDレイヤーツリー取得 | 元の階層・順序・名前・可視状態と0始まりのインデックスパスを表示（`tachie-psd-inspect`） |
| PSD合成プレビュー | PSD埋め込みプレビューとレイヤー合成結果をPNGで比較（`tachie-psd-render`） |
| 手動レイヤー切替 | インデックスパスで明示的に表示・非表示を指定してPNG生成。元PSDは保存・変更しない（`tachie-psd-variant`） |
| 固定透過キャンバス | 非表示レイヤーも考慮した候補範囲と固定クロップPNG（`tachie-psd-bounds` / `tachie-psd-variant --fixed-crop`）。エフェクトや将来の動きの完全な包含保証ではない |
| PSD互換性診断 | 合成差異が生じ得るブレンド・マスク等のリスクを報告（`tachie-psd-fidelity`） |
| 透過ProRes 4444 MOV | **同サイズのRGBA PNG状態を2枚以上**指定し、各状態を指定フレーム数保持したMOVを生成。24/30/60fps。独立復号で全フレームの透過・RGB・領域品質を検証（`tachie-prores-poc`） |
| 同期OTIO | **既存のMOV 1本＋一致するWAV 1本**から、映像1トラック・音声1トラックの個別OTIOを生成（`tachie-otio-poc`）。新規MOV生成とOTIOを連続実行する検証用Python APIもある |
| ProRes保持フレーム高速化 | `--reuse-packets`で明示的に有効化。対応条件では各状態を1回だけ圧縮し、パケットを再利用。通常は従来方式を使用し、最終MOVには同じ全フレーム品質検証を適用 |
| WAV音量解析・口状態JSON（Phase 1 Slice 1） | PCM WAVから24/30/60fpsでフレーム別RMSと開閉状態を決定論的に出力（`tachie-wav-mouth`）。単独ではPSD/MOV/OTIOを作成しない |
| 手動口レイヤー指定からMOV＋OTIO（Phase 1 Slice 2） | `tachie-mouth-render`で1 PSD・1 WAV・2つの口レイヤーインデックスを指定し、音量に連動した透過ProRes 4444 MOVと個別OTIOを生成。全フレーム復号検証あり。2026-10-30 の実PSD/WAV＋Resolveでの確認は中間の口の追加前。 |

## PSDを調べ、手動で状態PNGを生成する

```sh
cd "$HOME/Code/tachie-motion"
source .venv/bin/activate
tachie-psd-inspect "character.psd"
tachie-psd-bounds "character.psd"
tachie-psd-render "character.psd" --output-dir output/psd-preview
tachie-psd-variant "character.psd" --fixed-crop --output output/state-closed.png
tachie-psd-variant "character.psd" --show "4/0" --hide "4/2" --fixed-crop --output output/state-open.png
tachie-psd-fidelity "character.psd"
```

`--show` / `--hide` の `4/0` 等は説明用の例です。対象PSDの実際のレイヤーパスを `tachie-psd-inspect` で確認してください。2種類の状態PNGは同じサイズで、アルファチャンネルが必要です。

## WAVの音量から口状態JSONを生成する（Phase 1 Slice 1）

```sh
cd "$HOME/Code/tachie-motion"
source .venv/bin/activate
tachie-wav-mouth \
  --wav "speech.wav" \
  --fps 30 \
  --open-threshold 0.05 \
  --close-threshold 0.025 \
  --output output/mouth-frames.json
```

非圧縮整数PCM WAV（8/16/24/32-bit、mono・複数チャンネル）を解析し、各フレームのサンプル開始・終了位置、正規化RMS、口状態（`closed` / `open`）を出力します。WAVは変更しません。映像フレーム数は音声サンプル長から切り上げ、末尾は端数フレームになり得ます。

`--open-threshold` と `--close-threshold` は開閉のチャタリングを減らすための暫定閾値です。音声によって調整できます（`0 < close <= open <= 1`）。既存のJSON出力は上書きしません。**このCLIは口レイヤー・PSD・MOV・OTIOをまだ生成しません。**

## 手動口レイヤー指定で透過MOVと同期OTIOを生成する（Phase 1 Slice 2）

`tachie-psd-inspect`で口閉・口開のレイヤーインデックスパスを確認してから指定してください。次の`4/0`と`4/1`は例であり、実際のPSDに合わせて変更します。

`tachie-wav-mouth` の解析 JSON は従来どおり開閉の 2 状態です。`tachie-mouth-render` は開く区間の両端で、開き口を縦に縮めた中間の口を自動生成します。追加の引数は不要です。

```sh
cd "$HOME/Code/tachie-motion"
source .venv/bin/activate
tachie-psd-inspect "character.psd"
tachie-mouth-render --psd "character.psd" --wav "speech.wav" --mouth-closed "4/0" --mouth-open "4/1" --fps 30 --output-mov "output/speech.mov" --output-otio "output/speech.otio"
```

PSDの表示状態を基本として、指定した2つの口レイヤーだけを入れ替えます。非表示の親グループにある口レイヤーの強制表示や自動レイヤー検出はしません。元PSDとWAVは変更せず、既存のMOV・OTIOは上書きしません。

WAVのサンプル長を時間基準にし、映像の最終フレームだけ1フレーム未満を切り上げます。**セリフMOVには元WAV由来の非圧縮PCM音声を内包**します。個別OTIOはVideo/Audioの両トラックで同じMOVを参照し、音声は元のサンプル尺で1回だけ再生します。元WAVは変更せず、書き出し先へコピー・同梱しません。制作v5の複数キャラ出力では1発話につき音声内包MOVは最大1本とし、他のキャラMOVは無音声です。2026-11-06にMac実PSD/WAVで生成した単独PCM入りMOVと個別OTIOのDaVinci Resolve取り込み、透過・音声・同期・編集操作をHuman PASS確認しました。Windows・他編集ソフトは未検証です。

**旧独立PoCは別経路**：`tachie-otio-poc`は従来の既存MOVと元WAVを参照する試験コマンドのままです。元WAVはUnicodeを含む絶対パスで参照し、コピーしません。日本語・結合文字入りWAVについて2026-10-30にMac Resolve実機で参照のオンライン・同期を確認しました。現在のセリフMOV書き出しの音声形式・OTIO契約とは区別してください。可変フレームの口パクでは`--reuse-packets`最適化は利用しません。

## 透過MOVと個別OTIOを生成する

```sh
cd "$HOME/Code/tachie-motion"
source .venv/bin/activate
tachie-prores-poc \
  --frame output/state-closed.png \
  --frame output/state-open.png \
  --fps 30 --frames-per-state 15 \
  --reuse-packets \
  --output output/mouth.mov

tachie-otio-poc \
  --mov output/mouth.mov \
  --test-tone \
  --output output/mouth.otio
```

`--test-tone`は検証用WAVを生成します。実際の音声を使う場合は `--test-tone` の代わりに `--wav path/to/voice.wav` を指定し、MOVとWAVの尺を一致させてください。現在のCLIはWAVを解析してPNG状態を自動切替するものではありません。

`--reuse-packets`は省略可能です。FFmpegの対応条件を満たさない場合は従来方式へフォールバックします。出力先の既存ファイルは上書きせず、検証に失敗したMOVは公開しません。ファイルシステムが安全なハードリンク公開に非対応の場合もエラーになります。
