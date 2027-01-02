# Architecture proposal

## PNG フォルダを立ち絵に使う場合

Web 版の `character_source` で PSD ファイルと PNG フォルダを区別する。Finder の `png_folder` は既存のローカル選択サービスでフォルダを 1 つ選ぶ。Tailscale 経由のリクエストでは PNG フォルダを列挙しない。絶対パスを渡した `/api/psd` の応答に、PNG のときだけ `source_kind: "png_folder"` を付ける。初回だけ `pngPresets.ts` が各画像の固定表示を作る。復元時は既存のキャラ設定 v2・制作 v5 のパス、指紋、レイヤーパスと保存済みプリセットを使用する。

`web/png_folder.py` は直下の PNG をファイル名の自然順に並べ、同じ寸法のピクセルレイヤーとしてメモリ上に展開する。ファイルの読み取りには元の名前を使う。各レイヤーが全面サイズのため、キャンバス原点と余白は切替後も一定。Python では Pillow のアルファ合成を使い、ブラウザのプレビュー・書き出しには従来のレイヤー表示と固定範囲の処理を使う。変換済み PSD は保存しない。

キャラ設定 v2 と制作 v5 では、動く PNG プリセットだけに `pngMotion` を保存する。`kind` は `loop` または `talk`、`paths` は順序付きの重複しないレイヤーパス（2～200 枚、talk は 2 枚）、`intervalMs` は 1～60,000 の整数。先頭の画像だけを対象内の基本表示とし、対象外の表示はすべて保持する。連番候補は編集開始時だけファイル名末尾の数字を照合し、復元時は保存した順序を使う。プレビューは開始時に合成済み画像を用意し、経過時間から表示する画像を選ぶ。

`web/png_motion.py` は WAV のフレームごとの音量から発話区間を求める。クリップ音量反映後の正規化 RMS が 0.0125 以上のフレームと、その間の 200 ms 以内の無音を発話中とする。話者の talk は発話の先頭から 2 枚目、1 枚目の順で交互に動く。PSD の open のゲート・中間口や LAB 判定は使わない。話者以外や口パクなしでは基本表示に戻す。loop は待機も含めて先頭画像から再生する。切り替え番号は各区間の先頭からのフレーム数 × 1000 を `max(1000, fps × intervalMs)` で整数除算して求め、間隔の丸め誤差を累積させない。既存のタイムライン合成と同じ画像数・メモリ制限を適用し、有効な動作と間隔を MOV の再利用判定に含める。

フォルダの更新日時だけでは画像の上書きを検出できないため、並べた名前と各ファイルの stat 情報から指紋を作る。書き出し時は順序付きの名前と各 PNG の内容ハッシュから制作履歴・ポーズキャッシュ用の値を作り、公開前に再照合する。

## Resolve の固定クリップ音量（#90）

`timeline/clip_volume.py` が OTIO の Fairlight Clip Volume and Fades の volume パラメータと、Resolve 21.2.2 の DRT で確認した EffectFiltersBA の先頭の音量設定を読む。未知の DRT バイナリを推測で走査しない。固定値を確定できない場合は確認画面用の `volumeSkipped` を返し、ユーザーに通知する。制作 v5 には配置ごとに有効な非ゼロの `clipVolumeDb` だけを追加する。未指定は 0 dB。

open の発話に限り非ゼロの値を描画条件に含め、フレームの RMS に 10 の（dB / 20）乗を掛けてから開閉を判定する。原音の識別と MOV の PCM 照合は従来どおり。音声トラックのクリップを作る際に、話者 MOV とキャラなし WAV の両方で固定音量の Effect.1 を組み立てる。入力の任意のエフェクト情報は転記しない。

## open の中間の口（#88）

音量解析の開閉判定は維持し、MOV 用の `lipsync/open_mouth.py` で連続した開口区間の両端を中間の口にする。WAV ごとに計算し、表情の切替では発音を分断しない。Web では各フレームの有効なプリセットと目の状態を組み合わせて必要な画像だけを合成する。フレームに現れないプリセットも検証する。従来のタイムライン上限は 64 設定・RGBA 512 MiB。中間の口を含む単一プリセットの open にも画像の上限を適用する。WAV 内にランダムな瞬きが入りうる場合は、復元時の再抽選で上限判定が変わらないよう、瞬きが有効な各口形について開眼・閉眼の両方を見積もる。

`psd/half_open.py` が開き口の選択葉から透明余白とクリッピングで隠れた範囲を除き、共通の上下端から高さと中心を決める。同じ親の下で、非表示の差分を除いて連続する通常合成の葉は、クリッピング先と上描きがともに対象ならそれらも含めて先に合成し、縮小時に継ぎ目が透けるのを防ぐ。別グループに分かれたパーツや、表示中の固定レイヤーや背景に依存する描画モードを挟むパーツは、重なり順を保つため個別に縮める。この場合は境界が半透明になることがある。元の重なり順で一時的に縦縮小した画像に差し替え、合成後に戻す。固定クロップは差し替え前に計算し、PNG キャッシュのキーに変形対象のインデックスパスを含める。複雑なレイヤー効果やグループマスクの再現性は実素材での確認が必要。

open を使う発話の描画レシピだけに版を追加する。Resolve 連携の収納・復元時は、署名済み履歴に旧レシピが一致する場合に限り従来の 2 状態と単一プリセットの従来の制限を使う。通常出力と編集後の更新は新しい版を使う。

## Resolve メニューと連携専用の生成履歴（#86）

連携は制作 v5 の全体出力に限定。初回は未使用の保存先で `link="create"` を指定する。制作 JSON を文字列として OTIO メタデータに含めて署名し、署名値を更新時の版識別子とする。通常出力と同じ描画・履歴・公開処理を使う。更新は元の slot とパスを対応させ、トラック構造と参照の一致を公開前に確認する。収納と復元では描画レシピの一致も要求する。収納は全件を再利用できることを確認し、専用の一時フォルダへ排他的に移して再照合し、macOS のゴミ箱に送る。移動に失敗した場合は各 MOV を上書きせずに戻す。1 本の競合で他の復旧を止めず、残った退避先を通知する。Resolve が返すパスの Unicode 正規化が異なる場合は、署名済みパスと同一ファイルであることを確認してから元の表記を使う。移動中の強制終了では一時フォルダが残り得る。

Resolve の Lua は編集時には選択素材 1 件、折り畳み・展開時には対象の映像・音声素材のメタデータをユーザー専用ディレクトリへ CSV 出力する。Mac ランチャーが 8768 番で起動中に新しく作られた CSV を読み、連携 OTIO の署名・場所・素材所属を照合する。編集は URL フラグメントからパスと版を受けてすぐに消去し、ローカル POST で制作データを取得する。通常の制作 JSON と同じ参照検査を通す。収納と復元はランチャー内で行い、Web に削除 API を設けない。再リンクは Resolve 内で同一フォルダと生成名を照合して実行する。

専用タイムラインの収納は二段階で実行する。ランチャーは CSV の素材パス集合と FPS を署名付き OTIO と照合し、確認されたパス・版の組に対して 120 秒間だけ有効な一回分の承認をメモリに保持する。Lua は確認前後の配置を比べ、Resolve の `CreateCompoundClip` を実行。戻り値が空でも成功する場合があるため、実際の V1/A1、リンクと内側の各素材 ID・トラック・相対時刻・ソース開始位置を検査する。内側の素材一覧を再送し、承認と一致した場合のみランチャーが収納する。明示的な収納失敗時には展開を試みる。応答は要求ごとの空ディレクトリで伝える。処理中は 5 秒ごとに連番の空ディレクトリで実行中と伝える。受付前は 10 秒、受付後は最後の通知から 60 秒で応答待ちを打ち切り、状態確認を促す。

複合クリップの先頭マーカーにタイムライン ID とクリップ ID を保存する。復元では元のタイムライン上でこのマーカー、リンク、全長、展開先を検査する。生成完了後、映像素材を再リンクし、`DecomposeInPlace(true)` でその場に展開して再度配置を比較する。元の編集は Resolve プロジェクトが保持する。OTIO は MOV の再生成に使い、タイムラインの再読み込みはしない。

## Resolve タイムラインの取り込み（#84）

ブラウザで選んだファイルを `POST /api/production/import-timeline` に送る。OTIO は JSON、DRT はこの経路に限り application/octet-stream を許可し、共通の Host・Origin 検査を通す。DRT は ZIP の展開サイズと項目数を制限し、ファイルをディスクに展開せず、MediaPool の単一シーケンスと SeqContainer を照合する。添付例の MediaExtents は開始時刻・長さ（秒）として扱う。

最初の `list_tracks=true` は素材を開かずに FPS と音声トラックの番号・名前・件数を返す。空トラックも数えて A1 から採番し、同名のトラックを区別する。確認時は同じ File と選択した番号（例 `track=1&track=3`）を送る。選択したトラックだけで素材の参照先と対応形式を検査し、開始順に並べた各行の `track` で話者指定を照合する。番号省略時は従来どおり全トラックを取り込み、行に番号を付けない。

出演キャラの追加と話者判定は確認用の制作データ上で行う。明示指定は「キャラなし」も含めて `speakerManual` を有効にし、自動判定は残りの行だけを対象とする。確認後に制作を一括更新し、読み込み用のトラック番号は制作 JSON に保存しない。

OTIO は音声 Track 内の Clip と Gap を有理数で累積する。終端は Stack の source_range を優先し、省略時は最長トラックの長さを使う。選択外の音声や映像は編集情報だけで尺を求め、算出できないトラックは終端の候補から除く。選択外の終端に端数があれば最寄りのフレームに丸める（半フレームは切り上げ）。global_start_time は FPS の取得に使い、省略時は画面の FPS を使う。DRT は絶対フレームから開始タイムコードを引く。両形式を共通の開始時刻・尺・元 WAV 内の開始位置に変換する。音声トラック内の重なりは拒否する。

トラックを選んで取り込んだ制作 v5 は全行に `timelineStart`（タイムライン原点からの整数フレーム）と `sourceRange`（元 WAV 内の start・duration・rate）を保存する。前者のない既存制作は通常の順次配置のまま扱う。新しい項目を含む JSON は対応前のアプリでは開けない。選択番号を省いた API は重なりがある場合に絶対配置を返し、それ以外は従来の応答を保つ。

タイムラインモードの区間は開始を含み終了を含まない。同一話者の重なりは話者決定時、制作 JSON 読込・編集時、描画前に検査する。発話区間の和集合の外だけを待機とし、直前の終端に最初に到達した行に待機を結び付ける。既存の待機秒数とフレーム換算を使い、冒頭・途中の待機が絶対配置と一致することを検査する。末尾も同じ規則で最後の発話終了時点から数える。

`timeline/placement.py` で発話の開始・終了ごとにキャラ別の表示元を決める。本人の発話を優先し、それ以外は発話中の最も早い行を使う。同時開始は読み込み時の A 番号順。表示元が同じ隣接区間は結合する。中断後の聞き手のイン点は元のイン点にそのセリフの開始からの経過フレームを加える。音声は映像の切替から独立させて各発話を一度だけ配置し、キャラなしの重なりは空いている音声トラックへ振り分ける。個別出力も全体の配置と尺を保つ。

表示は `timelineView` のフレーム区間を共用する。上段は Canvas に全体を描き、現在の範囲を別の枠で重ねる。下段の横スクロールと拡大・縮小は `useTimelineViewport` が管理する。区間の共通部分は 3 人以上の重なりも結合して黄色で示す。選択時は WAV ID で一覧と詳細の表示位置を合わせる。表示位置と倍率は UI 内の一時状態。

詳細のクリップとタイムラインモードの長い一覧は表示範囲の前後を含めて描画する。一覧は `useMatrixWindow` が固定行高と上下の余白を管理し、選択と一括変更は全行の ID を使う。通常モードの並べ替えと待機入力は従来どおり全行を描画する。

試聴は WAV の指定範囲ごとに行う。変更点・LAB・MOV は元 WAV 基準で維持する。フレーム端が PCM 終端をわずかに超える場合は音声の残りを Gap にする。出力は両形式とも MOV と OTIO で、タイムコード原点は従来どおり 0。

## 瞬き時間の反映（D43・#77）

設定側で保存が成功した1回だけ、キャラID・PSDパス・指紋の一致する出演キャラのblinkTimingを置き換える。制作JSONの読込時に過去の保存イベントを再適用しない。

## 全キャラの瞬き時間（#77）

瞬き時間の一覧はブラウザのキャラ登録データを参照する。キャラIDで対象を特定して時間のみ更新し、選択と他キャラの設定は維持する。既存の保存値はPSDを再読込せずに表示し、初期値の欠落時は元PSDとの一致を検証してから保存する。

## 3タブとファイル選択履歴（D42・#77）

「セリフ」と「設定」は同じProductionWorkspaceと保存ハンドルを共有する。瞬き時間はキャラ編集側の排他制御下で保存する。PSD／WAV／出力先には用途別のlocalStorageからinitial_dirを渡す。JSONの読み書きは種類ごとに同じFile System Access APIのidを使い、非対応の読込はfile inputを使う。

## 制作JSONの書き出し先と保存キー（D41）

制作v5のトップレベルに任意の outputDir（絶対パス、未指定は省略または空文字）を格納する。JSONの書込ハンドルはメモリだけに保持し、読込確定時に破棄する。

## 同一フォルダへの更新と進捗（D40・#74）

保存先直下の制作名フォルダに全体と個別のOTIOを別名で保存する。署名付き履歴で出力先・対象・素材を照合し、他のOTIOが参照するMOVを保護する。初回はフォルダを排他公開し、更新時はbatch_publishで変更MOVと対象OTIOを順に置換する。progress_idで既存の進捗APIを利用する。

## 差分書き出しと待機MOV（D39・#74）

同一親フォルダ内の同名プロジェクトに対して署名付きOTIO履歴を照合する。発話はキャラID・WAV ID・実効設定と素材、待機はキャラ・プリセット・フレーム数・目の設定と素材で照合。個別出力と全体出力は同じ履歴を利用する。

## 旧版の制作v5の一括書き出し（#70〜#73）

POST /api/production/export は制作v5と保存先を受け取り、既存の書き出しロック下でキャラごとにWAV順に生成する。映像と静止画には同じ固定クロップ・倍率を適用し、音声は話者MOVまたは元WAVを参照する。非公開作業フォルダ内で生成と素材再確認を終え、新規名へ排他的に移動する。既存成果物の更新・履歴再利用は行わない。

## Production v5 audio preview (D38)

The selected row posts its path and registered WAV `source_identity` to `/api/wav-playback` for both playback and waveform display. The server verifies the open file before and after reading at most 128 MiB. It serves the verified bytes directly. Switching rows or leaving production cancels pending audio and stops playback. References below to the separate v4 speech screen and its export controls describe the retired UI.

Status: architecture boundaries include both implemented and proposed features. The Phase 0/1 Python CLI and initial local Web UI/API are implemented, while timeline/project editing remains planned. See [README](../README.md) for usable commands and [ROADMAP](ROADMAP.md) for progress.

## System

- Frontend: React + TypeScript + Vite. PSD tree, preview, WAV list, change-point timeline.
- Local API: Python + FastAPI. Project model, file selection, analysis/render job control.
- Core Python modules: psd-tools (PSD read), Pillow/NumPy (compositing, waveform), LAB parser, animation state evaluator, OTIO exporter.
- Video: installed FFmpeg CLI invoked with array arguments. Verify prores_ks/profile 4444/pixel format and alpha using ffprobe.
  - Optional repeated-hold optimization (`reuse_packets=True`, CLI `--reuse-packets`) encodes each source state once, then uses exact-timestamp ProRes key-packet stream copy. This option is disabled by default; unsupported conditions fall back to the original raw-frame encoder. The finished output is accepted only after packet SHA256/timestamp checks and the unchanged `inspect_prores()` all-frame decoded fidelity gate; on failed integrity checks no MOV is published. The optimization is intentionally opt-in; platform compatibility beyond tested environments remains a validation concern.
- Distribution: build frontend statically; serve from local backend. Bundling Python is undecided. FFmpeg is external.
- Local network: listen on loopback (127.0.0.1), not LAN by default. Protect file system operations and mutating API routes against unwanted origins.

## Data and rendering boundaries

1. PSD source: enumerate original tree, order and visibility; create stable in-project identities even when duplicate names exist. No automatic semantic classification.
2. Character profile: PSD reference, manual lip/eye bindings, presets, blink configuration, fixed canvas bounds, stable origin.
3. New production project v5 data contract (Issue #67): the opening interval is a distinct optional still-image gap; each WAV owns its own trailing interval (the final one is the ending) with nullable seconds override, following one project default. Each character stores nullable per-gap preset overrides; a missing override follows the character default without inheriting a preceding expression. An explicit lip preference persists across speaker changes while listener output resolves to none; automatic mode is based on later validated LAB inspection. Export resolution is original/half/quarter for MOV and PNG. The export folder is chosen when exporting, not persisted in v5.
4. Animation item: the current product supports one character's WAV utterances with independent initial presets and PCM-position change points. Under the approved **future** multi-character workflow (Issues #67–#74), a WAV drives animated MOVs for the speaker and listeners; listeners may blink/change preset but do not lip-sync. After each WAV (including the last), waiting is represented by a **static transparent PNG** chosen from that character's preset, with project-wide wait seconds and FPS. Wait PNGs do not animate or have preset change points; the separate idle MOV with optional blinking is a superseded draft design (PRs #56/#58/#65, not merged). Blink timings for animated MOVs are character-wide; a stored legacy seed may remain but does not control export.
4. Pure evaluator: (item, time) -> effective layer visibility and transforms. Preset first; only explicitly bound eyes/mouth are overridden.
5. Renderer: cache repeated combinations; composite transparent RGBA frames with consistent pixel/alpha/color treatment.
6. Encoder: stream frames to FFmpeg; export alpha ProRes 4444 MOV. Decode/reinspect rendered output for verification.
7. Timeline: **Currently**, a single utterance exports only its PCM-containing MOV (no individual OTIO), and a one-character batch exports MOVs plus one combined OTIO. **Planned** multi-character output has a separate video track per character, a single shared audio timeline, and static-PNG waiting clips after each WAV; audio from a speaker's WAV belongs only to that speaker's MOV, while no-character WAVs are referenced directly once in the OTIO without copying. These later features are not implemented in this PoC. See PRODUCT_SPEC for the approved contract.

## Selective utterance MOV reuse (Draft PR #63 / Issue #62)

Generation history resides in `metadata.tachie_motion_selective` inside the published combined OTIO, not the editable project JSON. A private per-user key at `~/.tachie-motion/reuse-history-v1.key` authenticates the *complete* OTIO document (manifest and both media tracks) using HMAC-SHA256. The key is not embedded in OTIO/MOV or copied into the export folder. A missing, altered, or differently provisioned key fails closed, forcing regeneration on a new installation. This does not protect against malicious code running with the same user's home-directory access. Each stable utterance ID maps to its published basename, SHA256 of an explicit-version render recipe, SHA256 of the published MOV and exact video/PCM timing. Original PSD/WAV/required LAB are hashed as regular files; the recipe includes effective visibility, mouth/eye, change points, blink settings and fps. Order/output path/conflict/session tokens are excluded. Renderer behavior changes must bump the explicit recipe revision.

The reuse candidate endpoint is read-only and advisory. Batch-start validates file names, original destinations and prior OTIO metadata. Each MOV request rechecks the requested item against the saved history, current source identity and bytes, current render recipe, the public MOV digest and independent video/PCM probes. Failure never silently authorizes reuse. The batch coordinator holds per-item identities; only new/dirty MOVs enter the private stage and publication set. The combined OTIO reads untouched public MOVs alongside staged dirty MOVs, but always writes final public paths into both media tracks. The whole-generation publisher still transactionally guards changed MOVs and the OTIO; reuse does not replace, rename, hardlink or republish the existing public MOV. Reorder-only batches publish the OTIO alone.

The output-name exception is approved D31: a verified existing MOV retains its historical public basename even if its original `{番号}` no longer matches the current WAV order. The UI presents the effective old filename and suggested new automatic filename separately. Name collisions fail closed. The initial scope is a single character and multiple utterance WAVs; `別名で保存` intentionally creates a fully new generation. A previously published timeline lacking valid history cannot grant reuse. Final CI/remote review/Mac Human/Resolve gates are separate and still required before merge.

## Module boundaries (anti-monolith)

Keep the interfaces small and independently testable; these are responsibility boundaries, not mandatory filenames:

- `frontend/src/features/psd/`: layer tree and visibility controls.
- `frontend/src/features/animation/`: preview, waveform and change-point timeline.
- `frontend/src/features/characters/`: presets, manual mouth/eye mappings and blink settings.
- `backend/api/`: thin HTTP endpoints and validation; no PSD or FFmpeg algorithms.
- `backend/domain/`: immutable character/item models, preset resolution and time/state evaluation.
- `backend/psd/`: reading PSD trees and composing layers.
- `backend/audio/`: WAV features and LAB parsing.
- `backend/render/`: canvas bounds, RGBA frame production and FFmpeg invocation (separate modules).
- `backend/timeline/`: OTIO model/export and media path rules.

Enforce the small-file review guidelines in [AGENTS.md](../AGENTS.md). Directory names may be adjusted after the PoC; do not introduce empty scaffolding merely to match this list.

## Timing and determinism

- Use integer samples, frame indices, or rational time representations to avoid floating-point drift.
- Segment durations derived from WAV; rounded video frames must not push later audio out of sync.
- Preserve stable media names and geometry on partial rerender.
- Blink timing parameters (interval, closed duration, jitter and first-blink phase) are persisted per character. Each utterance MOV export draws fresh randomness for its first blink and subsequent intervals; the stored legacy seed is ignored. Re-exporting the same WAV need not reproduce its blink timing. The pure frame scheduler remains deterministic when given explicit parameters and seed, enabling exact automated tests.
- Still frames or facial states may be cached; reference frame compositing must be deterministic.

## Initial proof-of-concept risks

- PSD effects/blend modes/clipping/masks/adjustments may not match Photoshop's appearance. Test against a genuine PSD and documented reference image.
- RGBA-to-ProRes alpha can exhibit fringe, incorrect alpha interpretation or wrong channel order. Verify transparency in Resolve and via frame decode.
- OTIO imports vary across editors. Test real DaVinci Resolve import, multi-video tracks, WAV sync and media relinking before claiming compatibility.
- Frozen canvas must include possible sprite bounds while keeping character anchor stable.
- Windows installation and FFmpeg discovery differ from macOS; test CI and manual smoke runs early.

## Live export progress and cancellation (Issue #44)

- 新規進捗予約APIは短時間だけ `export_lock` を取得し、既存バッチのアイドル失効判定後に進捗ジョブを予約する。実worker稼働中は誤って失効させない。旧タブのトークンを失った新規ブラウザでも10分失効後に新しい予約が可能。
- 一括開始の事前検証失敗は、未起動の同一トークン予約だけ終了する。公開に成功した一括処理は、その後の不要な解除HTTPの失敗で結果を覆さない。単一のPOST通信断と進捗成功ポーリングが逆順でも、終端を確認した編集ロックは解除する。


- `web/export_progress.py` owns a thread-safe in-memory, unguessable job-token registry independent of the media `export_lock`; a read-only progress endpoint and a cancellable request endpoint can respond while a long-running `asyncio.to_thread` render holds the export lock. Tokens do not embed private media paths.
- `render/sequence.py` signals successfully submitted FFmpeg frames. `render/cancel_monitor.py` watches the worker's cancellation token across blocking FFmpeg input writes, encoder waits, ffprobe metadata/packet checks, ProRes frame decode and PCM decode; the child is killed and reaped before a cancelled operation is reported. PSD image compositing remains cooperative between poses. The output's existing full-frame ProRes and PCM fidelity gates remain unchanged.
- The percent is a monotone stage-completion indicator, not elapsed-time extrapolation. Single export reaches 100% only after a public MOV commit. Batch MOVs enter a private stage and consume at most 90%; the remaining percentage covers combined OTIO and generation-wide publication. Public batch commit is a non-cancellable transaction protected by rollback.
- A browser close/disconnect never proves backend termination or success. Avoid claiming cancellation on request acceptance alone; the server reports explicit running/cancelling/finalizing/success/failed/cancelled states.
- Browser exports register a UUIDv4 with the progress registry **before** posting media work, making pre-start cancellation atomic and preventing a cancelled render from later starting. Terminal snapshots remain queryable for up to one hour across subsequent jobs. The batch coordinator notifies progress when its 10-minute idle lease expires, always under the media export lock. A disconnected batch client retains its editing lock while awaiting the authoritative terminal state; a cancellation request is finalized by the server after any in-flight worker exits. Session-scoped browser storage restores the progress ID after same-tab reload; no render or publish is inferred from a lost HTTP response.

## Diagnostics and tests

- Separate pure unit tests from renderer/encoder integration tests and Playwright E2E tests.
- Track application build, media hash/metadata (not private bytes), FFmpeg version, render options and failures.
- Solo MOV overwrite uses Linux `renameat2(RENAME_NOREPLACE)` or macOS `renamex_np(RENAME_EXCL)` for non-replacing, atomic isolation; unsupported filesystems fail closed. Never use check-then-unlink to remove a shared pathname. Retain older MOV generations in hidden manual-cleanup archives (not automatic recovery blockers), so repeated overwrites consume storage until the user reviews and deletes them. Interrupted recovery remains blocking. This guarantee does not cover concurrent mutation of the contents of an already-open inode.
- No background upload of private media. No source audio/PSD or generated MOV committed by default.

## Issue #49: per-WAV preset change points (Draft PR #50)

The utterance owns its sample-position change points and initial stable preset ID. The
front-end uses `presetChangePoints.ts` for immutable edits and exact frame-center
conversion, and `projectFile.ts` validates the JSON v4 list against WAV sample count
and the character snapshot's preset IDs. The existing single and batch paths share
`exportPayload`. The Python domain module `preset_timeline.py` validates sample
boundaries; `preset_timeline_render.py` composes complete preset states on the
PSD-wide fixed crop. Rendering/PCM mux/ProRes verification and publication remain
owned by the existing writer. v3 project files are not silently migrated.
These are Draft changes until independently validated and merged.
