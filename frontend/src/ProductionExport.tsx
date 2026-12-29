import { useEffect, useState } from "react";
import NativeFilePicker from "./NativeFilePicker";
import { serializeNextProjectFile, type NextProjectFile } from "./multiProjectFile";

type Props = {
  revision?: string;
  onRevision: (revision?: string) => void;
  settings: boolean;
  openSettings: () => void;
  project: NextProjectFile;
  disabled: boolean;
  setFolder: (path: string) => void;
  begin: () => boolean;
  finish: () => void;
};

export default function ProductionExport({ revision, onRevision, settings, openSettings, project, disabled, begin, finish, setFolder }: Props) {
  const folder = project.outputDir ?? "";
  const [token, setToken] = useState("");
  const running = !!token;
  const [progress, setProgress] = useState<{
    percent: number; stage: string; frames: number; frame_total: number;
  }>();
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    let timer: number;
    async function poll() {
      try {
        const response = await fetch("/api/export-progress/" + token,
          { signal: controller.signal, cache: "no-store" });
        if (response.ok) {
          const value = await response.json();
          if (!controller.signal.aborted) setProgress(value);
        }
      } catch { /* A transient polling failure must not abort the export. */ }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, 400);
    }
    timer = window.setTimeout(poll, 150);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [token]);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [actorId, setActorId] = useState("");
  const [reuse, setReuse] = useState(true);
  const [createLink, setCreateLink] = useState(false);
  const linked = !!revision || createLink;
  const actor = project.characters.find(c => c.id === actorId);
  useEffect(() => { if (!actor && actorId) setActorId(""); }, [actor, actorId]);
  const count = (actor ? 1 : project.characters.length) * project.wavs.length;
  async function render() {
    if (!begin()) return;
    setProgress(undefined);
    setResult("");
    setError("");
    try {
      const progress_id = crypto.randomUUID();
      setToken(progress_id);
      const response = await fetch("/api/production/export", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: JSON.parse(serializeNextProjectFile(project)), output_dir: folder,
          character_id: actor?.id ?? null, reuse, progress_id, link: revision ?? (createLink ? "create" : undefined) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "書き出せませんでした。");
      if (data.revision) {
        onRevision(data.revision);
        setCreateLink(false);
      }
      setResult((revision ? "更新しました。Resolveで「更新・再リンク」を実行してください。 " : "") + `書き出し完了 100%　${data.rendered ? "MOV生成 " + data.rendered + "件" : "OTIOのみ更新"}・MOV再利用 ${data.reused}件　Resolveで開くOTIO　${data.otio}`);
      if (data.warning) setError(data.warning);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setToken("");
      finish();
    }
  }
  return <section className="production-export panel">
    {settings ? <>
    <h2>Resolve用の書き出し</h2>
    <div className="input-row">
      <label>書き出すキャラ
        <select disabled={disabled || linked} value={actor?.id ?? ""} onChange={e => setActorId(e.target.value)}>
          <option value="">全員</option>
          {project.characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label><input type="checkbox" checked={reuse} disabled={disabled || linked}
        onChange={e => setReuse(e.target.checked)} />変更分だけ生成</label>
    </div>
    {!revision && <label><input type="checkbox" checked={createLink}
      disabled={disabled || !!actor || !reuse} onChange={e => setCreateLink(e.target.checked)} />
      Resolve連携用に作成（Mac・試験版）</label>}
    {createLink && <p className="hint">未使用の作品名を指定してください。OTIOに制作JSONと素材のパスを保存します。</p>}
    {revision && <button type="button" className="secondary" disabled={disabled}
      onClick={() => { onRevision(undefined); setResult(""); }}>連携を外して別名で書き出す</button>}
    <p className="hint">{count}件の発話MOV ＋ 待機MOV · {project.fps} fps　
      {actor ? "聞き手の映像も含め、音声は選択したキャラのみです。" :
        "音声は話者別です。「キャラなし」は元WAVを参照します。"}
      待機中の瞬きは待機プリセットの設定に従います。</p>
    <p className="hint">{reuse ? "変更のないMOVを再利用します。" :
      "すべての対象MOVを新しく生成します。"} 保存先の「{project.naming.projectName}」フォルダ内で、対象のMOVとOTIOを更新します。</p>
    <NativeFilePicker id="production-output" kind="output_dir" label="保存先" value={folder}
      onChange={setFolder} onSelected={setFolder} disabled={disabled || !!revision} onPickStart={begin} onPickFinish={finish} />
    </> : <button type="button" className="secondary" disabled={disabled}
      onClick={openSettings}>{folder ? "書き出し設定" : "設定で保存先を選ぶ"}</button>}
    {revision && <small>Resolve連携中 · 表情や口パクの変更を元のMOVに反映します。配置の変更は別名で保存してください。</small>}
    {folder && <small title={folder}>{folder.replace(/\/+$/, "")}/{project.naming.projectName}
      {!settings && (reuse ? "　変更分のみ" : "　全件生成")}</small>}
    <button type="button" className="primary" disabled={disabled || !count || !folder.trim()} onClick={() => void render()}>
      {running ? "書き出し中…" : revision ? "Resolve用のMOVを更新" : actor ? actor.name + "を書き出す" : "全員分を書き出す"}
    </button>
    {!count && !folder && <small>出演キャラとWAVを登録してください。</small>}
    {running && <div className="production-progress">
      <strong>{progress?.percent ?? 0}%</strong>
      <progress aria-label="書き出し進捗" value={progress?.percent ?? 0} max={100} />
      <span role="status">{progress?.stage ?? "素材と保存先を確認中…"}
        {!!progress?.frame_total && `　${progress.frames} / ${progress.frame_total} フレーム`}</span>
    </div>}
    {result && <p role="status">{result}</p>}
    {error && <p role="alert" className="warning">{error}</p>}
  </section>;
}
