import { useState } from "react";
import NativeFilePicker from "./NativeFilePicker";
import { serializeNextProjectFile, type NextProjectFile } from "./multiProjectFile";

type Props = {
  project: NextProjectFile;
  disabled: boolean;
  begin: () => boolean;
  finish: () => void;
};

export default function ProductionExport({ project, disabled, begin, finish }: Props) {
  const [folder, setFolder] = useState("");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const count = project.characters.length * project.wavs.length;
  async function render() {
    if (!begin()) return;
    setRunning(true);
    setResult("");
    setError("");
    try {
      const response = await fetch("/api/production/export", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: JSON.parse(serializeNextProjectFile(project)), output_dir: folder }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "書き出せませんでした。");
      setResult(`書き出し完了　MOV ${data.movies}件・PNG ${data.stills}件　Resolveで開くOTIO　${data.otio}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
      finish();
    }
  }
  return <details className="production-export">
    <summary>Resolve用に書き出す</summary>
    <p className="hint">{project.characters.length}人 × {project.wavs.length}件 · {project.fps} fps　新しいフォルダに全員分の透過MOV・待機PNG・全体OTIOを保存します。「キャラなし」の元WAVは書き出し後も移動しないでください。</p>
    <NativeFilePicker id="production-output" kind="output_dir" label="保存先" value={folder}
      onChange={setFolder} onSelected={setFolder} disabled={disabled} onPickStart={begin} onPickFinish={finish} />
    <button type="button" disabled={disabled || !count || !folder.trim()} onClick={() => void render()}>
      {running ? "書き出し中…" : "全員分を書き出す"}
    </button>
    {!count && <small>　出演キャラとWAVを登録してください。</small>}
    {running && <p role="status"><progress />　MOV {count}件と待機素材を生成・検証しています。画面を閉じずにお待ちください。</p>}
    {result && <p role="status">{result}</p>}
    {error && <p role="alert" className="warning">{error}</p>}
  </details>;
}
