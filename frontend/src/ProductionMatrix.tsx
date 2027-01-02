import { timelineView } from "./timelinePlacement";
import TimelineOverview from "./TimelineOverview";
import { useMatrixWindow } from "./useMatrixWindow";
import { useMemo, useState, type DragEvent } from "react";
import { reorderProjectWavs, resolveWaitSeconds, type NextProjectFile } from "./multiProjectFile";
import { useWavSelection } from "./useWavSelection";
import WavBatchBar from "./WavBatchBar";
import { applyBatch } from "./productionBatch";
import { removeProductionWav } from "./multiProjectEditing";
import { wavFilename } from "./utteranceItems";

export type Speakers = {
  available: readonly { id: string; name: string }[];
  assign: (wavId: string, speakerId: string | null) => void;
};

type Props = {
  speakers: Speakers;
  project: NextProjectFile;
  disabled: boolean;
  characterId?: string;
  onSelectWav: (id: string) => void;
  onEdit: (next: NextProjectFile) => boolean;
  onFocusCharacter: (id: string) => void;
  onPreset: (wavId: string, characterId: string, presetId: string) => void;
};

export default function ProductionMatrix({
  project, speakers, disabled, characterId, onSelectWav, onEdit, onFocusCharacter, onPreset,
}: Props) {
  const view = useMemo(() => timelineView(project), [project.wavs, project.fps]);
  const [follow, setFollow] = useState(0);
  const total = project.wavs.length;
  const selected = project.wavs.findIndex(w => w.id === project.selectedWavId);
  const viewport = useMatrixWindow(!!view, total, selected, follow);
  const [moving, setMoving] = useState<string>();
  const [marker, setMarker] = useState<string>();
  const dragType = "application/x-tachie-wav-id";
  function finish() {
    setMoving(undefined);
    setMarker(undefined);
  }
  function target(event: DragEvent<HTMLTableRowElement>, id: string, drop: boolean) {
    if (view || disabled || !moving || !event.dataTransfer.types.includes(dragType)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const after = event.clientY >= rect.top + rect.height / 2;
    if (!drop) {
      setMarker(id === moving ? undefined : (after ? "after" : "before") + id);
      return;
    }
    finish();
    if (moving !== id && event.dataTransfer.getData(dragType) === moving) {
      onEdit(reorderProjectWavs(project, moving, id, after));
    }
  }

  const animations = useMemo(() => new Map(project.characters.map(character => [
    character.id, new Map(character.animations.map(a => [a.wavId, a])),
  ])), [project.characters]);

  function updateWav(wavId: string, update: (old: NextProjectFile["wavs"][number]) =>
    NextProjectFile["wavs"][number]) {
    return onEdit({ ...project, wavs: project.wavs.map((wav) =>
      wav.id === wavId ? update(wav) : wav) });
  }

  const { ids, select } = useWavSelection(project, id => {
    if (view) setFollow(f => f+1);
    onSelectWav(id);
  });
  function spacer(height: number) {
    return height > 0 && <tr className="timeline-spacer" aria-hidden="true">
      <td colSpan={project.characters.length+3} style={{ height }} />
    </tr>;
  }
  return <>
    {view && <TimelineOverview project={project} view={view} follow={follow} disabled={disabled}
      select={id => {
        select(id);
        viewport.ref.current?.scrollIntoView({ block:"nearest", inline:"nearest" });
      }} />}
    <WavBatchBar project={project} ids={ids} disabled={disabled} onEdit={onEdit} />
    <div className="matrix" ref={viewport.ref}><table aria-rowcount={total+1}>
      <thead><tr><th>音声 · {project.wavs.length}</th><th>話者</th>
        {project.characters.map(c => <th key={c.id}>{c.name}</th>)}
        <th>待機</th>{!view && <th>操作</th>}
      </tr></thead>
      <tbody>
      {spacer(viewport.before)}
      {project.wavs.slice(viewport.first, viewport.limit).map((wav, offset) => {
        const index = viewport.first + offset;
        return <tr key={wav.id} style={{ height:viewport.rowHeight }} aria-rowindex={index+2} aria-selected={ids.has(wav.id)} data-production-wav-id={wav.id}
        data-insert={marker === "before" + wav.id ? "before" : marker === "after" + wav.id ? "after" : undefined}
        onDragOver={event => target(event, wav.id, false)}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setMarker(undefined);
        }}
        onDrop={event => target(event, wav.id, true)}>
        <td>
          {!view && <span className="wav-grip" title="ドラッグしてWAVを並べ替え"
            draggable={!disabled && project.wavs.length > 1}
            onDragStart={event => {
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData(dragType, wav.id);
              setMoving(wav.id);
            }} onDragEnd={finish}>⠿</span>}
          <button type="button" className="secondary"
            aria-pressed={ids.has(wav.id)} aria-current={project.selectedWavId === wav.id} title={wav.wavPath}
            disabled={disabled}
            onClick={event => select(wav.id, event)}>
            {index + 1} {wavFilename(wav.wavPath)}
          </button>
          {view && <div className="timeline-time">{view.rows[index].label}秒
            {view.rows[index].overlap && <small className="overlap-flag">同時発話</small>}</div>}
        </td>
        <td>
            <select aria-label={"話者: " + wav.id} value={wav.speakerId ?? ""}
              disabled={disabled}
              onChange={(event) => speakers.assign(wav.id, event.target.value || null)}>
              <option value="">キャラなし</option>
              {project.characters.map((character) =>
                <option key={character.id} value={character.id}>{character.name}</option>)}
              {!!speakers.available.length && <optgroup label="登録済み・選ぶと出演に追加">
                {speakers.available.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </optgroup>}
            </select>
            {wav.speakerManual ? <small className="speaker-mode">手動</small> :
              wav.speakerId ? <small className="speaker-mode automatic">自動</small> :
              <button type="button" className="speaker-pin" disabled={disabled}
                aria-label={"キャラなしに固定: " + wav.id} title="この行を話者判定の対象から外す"
                onClick={() => speakers.assign(wav.id, null)}>固定</button>}
            {!project.characters.length && !speakers.available.length &&
              <small>キャラクター画面で立ち絵と既定プリセットを設定してください</small>}
        </td>
        {project.characters.map(character => {
          const animation = animations.get(character.id)?.get(wav.id);
          return <td key={character.id} data-focused={project.selectedWavId === wav.id && characterId === character.id}
            className={wav.speakerId === character.id ? "speaker" : ""}>
            {animation && <select disabled={disabled}
              aria-label={"初期プリセット: " + character.id + " / " + wav.id}
              value={animation.presetId}
              onFocus={() => {
                select(wav.id);
                onFocusCharacter(character.id);
              }}
              onChange={event => onPreset(wav.id, character.id, event.target.value)}>
              {character.profile.collection.items.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>}
          </td>;
        })}
        {view ? <td>{wav.waitAfter ? wav.waitSecondsOverride + "秒" : "—"}</td> : <>
          <td className="wait-cell">
            <label>
              <input type="checkbox" checked={wav.waitAfter} disabled={disabled}
                aria-label={"待機あり: " + wav.id}
                onChange={(event) => onEdit(applyBatch(project, new Set([wav.id]), {
                  field: "wait", enabled: event.target.checked, seconds: null,
                }))} />
              待機
            </label>
            {wav.waitAfter && <>
              <span>{resolveWaitSeconds(project, wav.id)}秒</span>
              <label title="個別秒数">
                <input aria-label={"個別秒数: " + wav.id} inputMode="decimal"
                  disabled={disabled} key={wav.id + ":" + (wav.waitSecondsOverride ?? "default")}
                  defaultValue={wav.waitSecondsOverride ?? ""} placeholder="基本値を使用"
                  onBlur={({ currentTarget: input }) => {
                    if (!updateWav(wav.id, old => ({ ...old, waitSecondsOverride: input.value || null }))) {
                      input.value = wav.waitSecondsOverride ?? "";
                    }
                  }} />
              </label>
              <button type="button" className="secondary" disabled={disabled ||
                wav.waitSecondsOverride === null}
                aria-label={"基本値に戻す: " + wav.id}
                onClick={() => updateWav(wav.id, (old) =>
                  ({ ...old, waitSecondsOverride: null }))} title="基本値に戻す">↺</button>
            </>}
          </td>
          <td>
            <button type="button" className="secondary" disabled={disabled || index === 0}
              aria-label={"WAVを上へ: " + wavFilename(wav.wavPath)}
              onClick={() => onEdit(reorderProjectWavs(project, wav.id, project.wavs[index - 1].id, false))}>
              ↑
            </button>
            <button type="button" className="secondary"
              disabled={disabled || index === project.wavs.length - 1}
              aria-label={"WAVを下へ: " + wavFilename(wav.wavPath)}
              onClick={() => onEdit(reorderProjectWavs(project, wav.id, project.wavs[index + 1].id, true))}>
              ↓
            </button>
            <button type="button" className="secondary" disabled={disabled}
              aria-label={"WAV登録を削除: " + wavFilename(wav.wavPath)}
              onClick={() => {
                if (window.confirm("WAVの登録と各キャラの対応する設定を削除しますか？元WAVは削除しません。")) {
                  onEdit(removeProductionWav(project, wav.id));
                }
              }}>削除</button>
          </td>
        </>}
      </tr>;
      })}
      {spacer(viewport.after)}
      </tbody></table></div></>;
}
