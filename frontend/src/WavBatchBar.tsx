import { isTimeline } from "./timelinePlacement";
import { useEffect, useState } from "react";
import { applyBatch, sortWavs, type BatchChange, type SortOrder } from "./productionBatch";
import type { NextProjectFile } from "./multiProjectFile";
import { wavFilename, type LipMode } from "./utteranceItems";
import { inspectLab } from "./useProductionLab";

type Props = {
  project: NextProjectFile;
  ids: Set<string>;
  disabled: boolean;
  onEdit: (project: NextProjectFile) => boolean;
};

export default function WavBatchBar(props: Props) {
  const { project, ids, disabled, onEdit } = props;
  if (project.wavs.length < 2) return null;
  return <div className="input-row wav-batch">
    {!isTimeline(project) && <select aria-label="WAVの並べ替え" disabled={disabled} value=""
      onChange={e => onEdit({ ...project, wavs: sortWavs(project.wavs, project.characters,
        e.target.value as SortOrder) })}>
      <option value="" disabled>並べ替え</option>
      <option value="asc">ファイル名 ↑（自然順）</option>
      <option value="desc">ファイル名 ↓（自然順）</option>
      <option value="cast">キャラ登録順</option>
    </select>}
    {ids.size < 2 ? <small>WAV名を Shift で範囲選択、⌘ / Ctrl で追加・解除</small> :
      <BatchEditor key={JSON.stringify([[...ids], project.characters.map(c => c.id)])} {...props} />}
  </div>;
}

function BatchEditor({ project, ids, disabled, onEdit }: Props) {
  const [open, setOpen] = useState(false);
  const [field, setField] = useState<BatchChange["field"] | "">("");
  const [target, setTarget] = useState("");
  const [value, setValue] = useState("");
  const [seconds, setSeconds] = useState("");
  const character = project.characters.find(c => c.id === target);
  const pngTalk = character?.profile.collection.items.some(p => p.pngMotion?.kind === "talk");
  const canSpeak = (c: NextProjectFile["characters"][number]) =>
    c.profile.collection.items.some(p => p.mouthMotionEnabled !== false);
  const options = project.characters.map(c =>
    <option key={c.id} value={c.id} disabled={field === "lip" && !canSpeak(c)}>{c.name}</option>);
  const [labResult, setLabResult] = useState<{ rows: NextProjectFile["wavs"]; message: string }>();
  const labStatus = labResult?.rows === project.wavs ? labResult.message : "LAB確認中…";
  const needsLab = open && field === "lip" && value === "aiueo" && !!character && canSpeak(character) && !pngTalk;
  // The editor remounts when the selected IDs or their order change.
  useEffect(() => {
    if (!needsLab) { setLabResult(undefined); return; }
    const controller = new AbortController();
    const { signal } = controller;
    async function verify() {
      setLabResult(undefined);
      for (const row of project.wavs) {
        if (!ids.has(row.id)) continue;
        const lab = await inspectLab(row.wavPath, row.wav.source_identity, signal);
        if (signal.aborted) return;
        if (lab.status !== "valid") {
          setLabResult({ rows: project.wavs, message: wavFilename(row.wavPath) + " の有効なLABを確認できません" });
          return;
        }
      }
      setLabResult({ rows: project.wavs, message: "" });
    }
    void verify();
    return () => controller.abort();
  }, [needsLab, project.wavs]);

  function change(): BatchChange | undefined {
    if (!value) return;
    if (field === "speaker") return { field, speakerId: value === ":none" ? null : value.slice(1) };
    if (field === "wait") return { field, enabled: value !== "off", seconds: value === "custom" ? seconds : null };
    if (!character) return;
    if (field === "preset") return { field, characterId: target, presetId: value };
    if (field === "lip" && canSpeak(character)) return { field, characterId: target, mode: value === "auto" ? null : value as LipMode };
  }
  const patch = change();
  function close() {
    setOpen(false);
    setField("");
    setValue("");
    setTarget("");
    setSeconds("");
  }
  return <>
    <strong>{ids.size}件選択中</strong>
    {!open ? <button type="button" disabled={disabled} onClick={() => setOpen(true)}>一括変更</button> :
      <fieldset disabled={disabled} className="input-row">
        <select aria-label="一括変更の項目" value={field} onChange={e => {
          setField(e.target.value as typeof field);
          setValue("");
          setTarget("");
        }}>
          <option value="">変更項目を選択</option>
          <option value="speaker">話者</option>
          <option value="preset" disabled={!options.length}>初期プリセット</option>
          <option value="lip" disabled={!project.characters.some(canSpeak)}>口パク</option>
          {!isTimeline(project) && <option value="wait">セリフ後の待機</option>}
        </select>
        {field === "speaker" && <select aria-label="変更後の話者" value={value} onChange={e => setValue(e.target.value)}>
          <option value="">話者を選択</option><option value=":none">キャラなしに固定</option>
          {project.characters.map(c => <option key={c.id} value={"@" + c.id}>{c.name}</option>)}
        </select>}
        {(field === "preset" || field === "lip") &&
          <select aria-label="対象キャラ" value={target} onChange={e => {setTarget(e.target.value); setValue("");}}>
            <option value="">対象キャラ</option>{options}
          </select>}
        {character && field === "preset" &&
          <select aria-label="変更後の初期プリセット" value={value} onChange={e => setValue(e.target.value)}>
            <option value="">表情を選択</option>
            {character.profile.collection.items.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>}
        {character && field === "lip" && canSpeak(character) && <>
          <select aria-label="変更後の口パク" value={value} onChange={e => setValue(e.target.value)}>
            <option value="">方式を選択</option><option value="auto">{pngTalk ? "自動（おしゃべり）" : "自動（LAB判定）"}</option>
            <option value="none">なし</option>
            {!pngTalk && <><option value="open">open</option><option value="aiueo">aiueo</option></>}
          </select>
          <small>{needsLab && labStatus || "聞き手の間は設定を保持し、口パクしません"}</small>
        </>}
        {field === "wait" && <>
          <select aria-label="変更後の待機" value={value} onChange={e => setValue(e.target.value)}>
            <option value="">待機を選択</option><option value="default">基本値に戻す</option>
            <option value="custom">秒数を指定</option><option value="off">待機なし</option>
          </select>
          {value === "custom" && <label><input inputMode="decimal" size={7} aria-label="一括の秒数"
            value={seconds} onChange={e => setSeconds(e.target.value)} /> 秒</label>}
          {value === "off" && <small>各キャラの待機表情と個別秒数も解除します</small>}
        </>}
        <button type="button" disabled={!patch || (needsLab && !!labStatus) || (value === "custom" && field === "wait" && !seconds)}
          onClick={() => { if (patch && onEdit(applyBatch(project, ids, patch))) close(); }}>{ids.size}件に適用</button>
        <button type="button" className="secondary" onClick={close}>キャンセル</button>
      </fieldset>}
  </>;
}
