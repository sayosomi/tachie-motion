# tachie-motion

PSD の立ち絵を合成音声に合わせて動かし、DaVinci Resolve で編集できる透過 MOV と OTIO を作るローカル Web アプリです。

**この版で書き出せるのは 1 キャラ分です。** 複数キャラを編集する「制作（試作）」では JSON の保存・復元まで利用できます。複数キャラの書き出しと Mac のダブルクリック起動は [開発版の使い方](https://github.com/sayosomi/tachie-motion/blob/sayosomi/issue-68-character-preset-groups/README.md) を参照してください。

## 初回セットアップ（Mac）

Python 3.11 以降、Node.js と npm、FFmpeg（`ffmpeg`・`ffprobe`）を用意します。ブラウザは Chrome または Edge を使います。以下はリポジトリを `~/Code/tachie-motion` に置いた場合の手順です。

```sh
cd "$HOME/Code/tachie-motion"
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -e .
npm --prefix frontend ci
```

## 起動と終了

```sh
cd "$HOME/Code/tachie-motion"
.venv/bin/python scripts/run_mac_web.py
```

`MAC_READY` が表示されたら [編集画面](http://127.0.0.1:8765/) を開きます。Finder 連携には 8766 番を使います。終了時はターミナルで **Ctrl+C** を押します。

## 1 キャラの動画を作る

1. **プリセット** で PSD を開き、元の階層のまま表情と目・口のレイヤーを指定します。設定だけを保存する場合はキャラクター設定 JSON を使います。
2. **セリフ** で WAV を追加し、一覧を再生順に並べます。各 WAV に表情、変更点、口パク、FPS を指定します。音量で開閉するなら open、母音に合わせるなら同名の有効な LAB と aiueo 用の口形が必要です。
3. **制作プロジェクト** の「JSONを保存」で編集内容を保存します。元の PSD・WAV・LAB は含まれないため、別途保管してください。
4. 出力先とファイル名を確認して書き出します。

| 出力対象 | 生成するファイル |
| --- | --- |
| 選択中の WAV | 音声入りの透過 ProRes 4444 MOV 1 本 |
| WAV 全件 | 各 MOV と一覧順の全体 OTIO 1 本 |

全件の上書きでは、署名付き履歴と素材・設定・出力を照合して変更のない MOV を再利用します。別名保存では全件を生成します。Resolve には全体 OTIO を読み込みます。音声は MOV に含まれるため、同じ WAV を追加すると二重再生になります。

## 複数キャラの編集を試す

「制作（試作）」でキャラクター設定 JSON v2 と共通の WAV を登録し、話者・表情・待機時間を編集できます。**試作画面は制作 JSON v5 専用**です。「セリフ」の v4 は読み込み・変換できません。再読み込みの前に保存してください。

## 関連資料

- [CLI と検証用コマンド](docs/CLI.md) · [Android から Mac に接続](docs/ANDROID.md)
- [PSD の再現性と制限](docs/PSD_FIDELITY.md) · [製品仕様](docs/PRODUCT_SPEC.md) · [決定記録](docs/DECISIONS.md)
- [開発状況](docs/ROADMAP.md) · [設計](docs/ARCHITECTURE.md) · [テスト計画](docs/TEST_PLAN.md)

Windows 実機での動作保証と配布形式は未確定です。OSS ライセンスは未決定です。
