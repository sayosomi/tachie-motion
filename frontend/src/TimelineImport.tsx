import { useRef, useState } from "react";
import { chooseJson, timelinePicker } from "./browserJsonOpen";
import { inspectTimeline } from "./inspectTimeline";
import type { NextProjectFile } from "./multiProjectFile";
import { wavFilename } from "./utteranceItems";

type Props = {
  project: NextProjectFile;
  busy: boolean;
  begin: () => boolean;
  finish: () => void;
  apply: (next: NextProjectFile) => Promise<void>;
};

export default function TimelineImport({ project, busy, begin, finish, apply }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [candidate, setCandidate] = useState<NextProjectFile>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");

  async function load(source: File | Promise<File | null>) {
    if (!begin()) return;
    setError("");
    setChecking(true);
    try {
      const file = await source;
      if (file) {
        const next = await inspectTimeline(file, project);
        setCandidate(next);
        dialog.current!.showModal();
        return;
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setChecking(false);
    }
    finish();
  }

  async function close(accept: boolean) {
    if (!candidate) return;
    dialog.current?.close();
    setCandidate(undefined);
    try {
      if (accept) await apply(candidate);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      finish();
    }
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
    {checking && <span role="status">タイムラインと元のWAVを確認中…</span>}
    {error && <span role="alert" className="warning">{error}</span>}
    <dialog ref={dialog} className="timeline-import" aria-label="タイムラインの確認"
      onCancel={event => { event.preventDefault(); void close(false); }}>
      {candidate && <>
        <h2>タイムラインの確認</h2>
        <p>WAV {candidate.wavs.length}件　·　{candidate.fps} fps　·　冒頭の待機 {candidate.openingWait.secondsOverride ?? "0"}秒</p>
        <div className="timeline-rows">
          <table>
            <thead><tr><th>順</th><th>WAV</th><th>使用範囲（秒）</th><th>直後の待機（秒）</th></tr></thead>
            <tbody>{candidate.wavs.map(({ id, wavPath, wav, sourceRange: range, waitSecondsOverride }, i) =>
              <tr key={id}>
                <td>{i + 1}</td><td title={wavPath}>{wavFilename(wavPath)}</td>
                <td>{range ? (range.start / range.rate).toFixed(3) + " – " +
                  ((range.start + range.duration) / range.rate).toFixed(3)
                  : "0 – " + wav.duration_seconds.toFixed(3)}</td>
                <td>{waitSecondsOverride ?? "なし"}</td>
              </tr>)}</tbody>
          </table>
        </div>
        <p className="hint">出演キャラを残して話者を自動判定します。音量・フェード・映像は取り込みません。</p>
        {!!project.wavs.length && <p className="warning">現在のセリフ{project.wavs.length}件と演出・待機を置き換えます。未保存の変更は失われます。</p>}
        <div className="input-row">
          <button type="button" onClick={() => void close(false)}>キャンセル</button>
          <button type="button" className="primary" onClick={() => void close(true)}>
            {project.wavs.length ? "セリフを置き換える" : "セリフに取り込む"}
          </button>
        </div>
      </>}
    </dialog>
  </>;
}
