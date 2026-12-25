import { useEffect, useState } from "react";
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
  const [actorId, setActorId] = useState("");
  const [reuse, setReuse] = useState(true);
  const actor = project.characters.find(c => c.id === actorId);
  useEffect(() => { if (!actor && actorId) setActorId(""); }, [actor, actorId]);
  const count = (actor ? 1 : project.characters.length) * project.wavs.length;
  async function render() {
    if (!begin()) return;
    setRunning(true);
    setResult("");
    setError("");
    try {
      const response = await fetch("/api/production/export", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: JSON.parse(serializeNextProjectFile(project)), output_dir: folder,
          character_id: actor?.id ?? null, reuse }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "書き出せませんでした。");
      setResult(`書き出し完了　${data.rendered ? "MOV生成 " + data.rendered + "件" : "OTIOのみ更新"}・MOV再利用 ${data.reused}件　Resolveで開くOTIO　${data.otio}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
      finish();
    }
  }
  return <details className="production-export">
    <summary>Resolve用に書き出す</summary>
    <div className="input-row">
      <label>書き出すキャラ
        <select disabled={disabled} value={actor?.id ?? ""} onChange={e => setActorId(e.target.value)}>
          <option value="">全員</option>
          {project.characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label><input type="checkbox" checked={reuse} disabled={disabled}
        onChange={e => setReuse(e.target.checked)} />変更分だけ生成</label>
    </div>
    <p className="hint">{count}件の発話MOV ＋ 待機MOV · {project.fps} fps　
      {actor ? "聞き手の映像も含め、音声は選択したキャラのみです。" :
        "音声は話者別です。「キャラなし」は元WAVを参照します。"}
      待機中の瞬きは待機プリセットの設定に従います。</p>
    <p className="hint">{reuse ? "同じ保存先・制作名の検証済みMOVを再利用します。以前の出力フォルダも残してください。" :
      "すべての対象MOVを新しく生成します。"} 毎回、新しいフォルダにOTIOを保存します。</p>
    <NativeFilePicker id="production-output" kind="output_dir" label="保存先" value={folder}
      onChange={setFolder} onSelected={setFolder} disabled={disabled} onPickStart={begin} onPickFinish={finish} />
    <button type="button" disabled={disabled || !count || !folder.trim()} onClick={() => void render()}>
      {running ? "書き出し中…" : actor ? actor.name + "を書き出す" : "全員分を書き出す"}
    </button>
    {!count && <small>　出演キャラとWAVを登録してください。</small>}
    {running && <p role="status"><progress />　MOV {count}件と待機素材を生成・検証しています。画面を閉じずにお待ちください。</p>}
    {result && <p role="status">{result}</p>}
    {error && <p role="alert" className="warning">{error}</p>}
  </details>;
}
