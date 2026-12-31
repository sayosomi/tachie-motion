import { formatClipVolume, timelineView } from "./timelinePlacement";
import { useLayoutEffect, useRef, useState } from "react";
import { chooseJson, timelinePicker } from "./browserJsonOpen";
import { inspectTimeline, listTracks, type TimelinePreview, type TrackSelection } from "./inspectTimeline";
import type { NextProjectFile } from "./multiProjectFile";
import type { useProductionLibrary } from "./ProductionLibrary";
import { assertCurrentLibrary } from "./productionSpeakers";
import TimelineTracks from "./TimelineTracks";
import { wavFilename } from "./utteranceItems";

type Props = {
  project: NextProjectFile;
  library: ReturnType<typeof useProductionLibrary>;
  busy: boolean;
  begin: () => boolean;
  finish: () => void;
  apply: (next: NextProjectFile) => void;
};

function Preview({ preview }: { preview: TimelinePreview }) {
  const { project, numbers, failures, skipped } = preview;
  const view = timelineView(project);
  const cast = new Map(project.characters.map(c => [c.id, c.name]));
  return <>
    <p>WAV {project.wavs.length}件　·　{project.fps} fps　·　冒頭の待機 {project.openingWait.secondsOverride ?? "0"}秒</p>
    <div className="timeline-rows">
      <table>
        <thead><tr><th>順</th><th>WAV</th><th>トラック</th><th>話者</th><th>音量</th>
          <th>開始 – 終了（秒）</th><th>使用範囲（秒）</th><th>直後の待機（秒）</th></tr></thead>
        <tbody>{project.wavs.map(({ id, wavPath, wav, sourceRange: range, waitSecondsOverride, speakerId, clipVolumeDb }, i) =>
          <tr key={id}>
            <td>{i + 1}</td><td title={wavPath}>{wavFilename(wavPath)}</td>
            <td>A{numbers[i]}</td><td>{speakerId ? cast.get(speakerId) : "キャラなし"}</td>
            <td>{skipped.has(id) ? <span className="warning">対象外</span> : formatClipVolume(clipVolumeDb)}</td>
            <td>{view?.rows[i].label}{view?.rows[i].overlap && <small className="overlap-flag">同時発話</small>}</td>
            <td>{range ? (range.start / range.rate).toFixed(3) + " – " +
              ((range.start + range.duration) / range.rate).toFixed(3)
              : "0 – " + wav.duration_seconds.toFixed(3)}</td>
            <td>{waitSecondsOverride ?? "なし"}</td>
          </tr>)}</tbody>
      </table>
    </div>
    {!!failures.length && <p className="warning" role="alert">{failures.join("　")}</p>}
    {!!skipped.size && <p role="alert" className="warning">固定音量を読み取れない {skipped.size} 件は 0 dB で取り込みます。</p>}
    <p className="hint">配置とFPSを固定し、出演キャラを維持します。クリップの固定音量は open と出力 OTIO に反映します。
      フェード、音量のキーフレーム、トラックの処理、映像は取り込みません。</p>
  </>;
}

export default function TimelineImport({ project, library, busy, begin, finish, apply }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [selection, setSelection] = useState<TrackSelection>();
  const [preview, setPreview] = useState<TimelinePreview>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const count = selection?.tracks.filter(t => t.enabled).length ?? 0;

  useLayoutEffect(() => {
    if (selection && !dialog.current?.open) dialog.current?.showModal();
  }, [selection]);

  async function load(source: File | Promise<File | null>) {
    if (!begin()) return;
    setError("");
    setChecking(true);
    try {
      const file = await source;
      if (file) {
        setSelection(await listTracks(file, project.fps));
        return;
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setChecking(false);
    }
    finish();
  }

  async function inspect() {
    if (!selection || pending.current || !count) return;
    const request = new AbortController();
    pending.current = request;
    setError("");
    setChecking(true);
    try {
      const next = await inspectTimeline(selection, project, library.snapshot, request.signal);
      if (!request.signal.aborted) setPreview(next);
    } catch (failure) {
      if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setChecking(false);
      }
    }
  }

  function close(accept: boolean) {
    if (accept && preview) {
      try {
        if (preview.snapshot) assertCurrentLibrary(preview.snapshot);
        apply(preview.project);
      } catch (failure) {
        setPreview(undefined);
        setError(failure instanceof Error ? failure.message : String(failure));
        return;
      }
    }
    pending.current?.abort();
    pending.current = null;
    dialog.current?.close();
    setSelection(undefined);
    setPreview(undefined);
    setChecking(false);
    setError("");
    finish();
  }

  return <>
    <button type="button" className="secondary" disabled={busy} onClick={() => {
      const file = chooseJson(timelinePicker, input.current);
      if (file) void load(file);
    }}>OTIO / DRTを読み込む</button>
    <input hidden type="file" accept=".otio,.drt" ref={input} disabled={busy}
      aria-label="Resolveタイムライン" onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void load(file);
      }} />
    {!selection && checking && <span role="status">トラックを確認中…</span>}
    {!selection && error && <span role="alert" className="warning">{error}</span>}
    <dialog ref={dialog} className="timeline-import" aria-labelledby="timeline-heading"
      onCancel={event => { event.preventDefault(); close(false); }}>
      {selection && <>
        <h2 id="timeline-heading">{preview ? "タイムラインの確認" : "読み込むトラックと話者"}</h2>
        {preview ? <>
          <Preview preview={preview} />
          {!!project.wavs.length && <p className="warning">現在のセリフ{project.wavs.length}件と演出・待機を置き換えます。未保存の変更は失われます。</p>}
        </> : <>
          <p>{selection.file.name}　·　{selection.fps} fps　·　{count}トラック選択中</p>
          <TimelineTracks tracks={selection.tracks} cast={project.characters} available={library.available}
            disabled={checking} change={tracks => { setSelection({ ...selection, tracks }); setError(""); }} />
        </>}
        {error && <p role="alert" className="warning">{error}</p>}
        <div className="input-row">
          <button type="button" onClick={() => close(false)}>キャンセル</button>
          {preview ? <>
            <button type="button" onClick={() => setPreview(undefined)}>トラック選択に戻る</button>
            <button type="button" className="primary" onClick={() => close(true)}>
              {project.wavs.length ? "セリフを置き換える" : "セリフに取り込む"}
            </button>
          </> : <button type="button" className="primary" disabled={!count || checking} onClick={() => void inspect()}>
            {checking ? "WAVを確認中…" : "取り込み内容を確認"}
          </button>}
        </div>
      </>}
    </dialog>
  </>;
}
