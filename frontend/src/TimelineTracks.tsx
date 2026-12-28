import type { TrackChoice } from "./inspectTimeline";

type Character = { id: string; name: string };

type Props = {
  tracks: TrackChoice[];
  cast: Character[];
  available: Character[];
  disabled: boolean;
  change: (tracks: TrackChoice[]) => void;
};

export default function TimelineTracks({ tracks, cast, available, disabled, change }: Props) {
  const all = tracks.every(track => track.enabled || !track.count);
  function update(track: TrackChoice, edit: Partial<TrackChoice>) {
    change(tracks.map(t => t === track ? { ...t, ...edit } : t));
  }

  return <>
    <div className="track-selection-bar">
      <label>
        <input type="checkbox" disabled={disabled} checked={all}
          ref={box => { if (box) box.indeterminate = !all && tracks.some(t => t.enabled); }}
          onChange={e => change(tracks.map(t => ({ ...t, enabled: t.count > 0 && e.target.checked })))} />
        すべて選択
      </label>
      <span>話者</span>
    </div>
    <div className="timeline-tracks">
      {tracks.map(track => {
        const { number, speaker, enabled, name, count } = track;
        const value = speaker === undefined ? "auto" : speaker === null ? "none" : "id:" + speaker;
        return <div key={number} className="timeline-track">
          <label>
            <input type="checkbox" checked={enabled} disabled={disabled || !count}
              onChange={e => update(track, { enabled: e.target.checked })} />
            <strong>A{number}</strong>
            <span>{name}</span>
            <small>{count}件</small>
          </label>
          <select aria-label={"A" + number + "の話者"} value={value} disabled={disabled || !enabled}
            onChange={e => {
              const id = e.target.value;
              update(track, { speaker: id === "auto" ? undefined : id === "none" ? null : id.slice(3) });
            }}>
            <option value="auto">WAV名から自動判定</option>
            <option value="none">キャラなし（固定）</option>
            {cast.map(c => <option key={c.id} value={"id:" + c.id}>{c.name}</option>)}
            {!!available.length && <optgroup label="登録済み・取り込み時に出演に追加">
              {available.map(c => <option key={c.id} value={"id:" + c.id}>{c.name}</option>)}
            </optgroup>}
          </select>
        </div>;
      })}
    </div>
    <p className="hint">BGMや効果音のチェックを外してください。選んだトラックのセリフを開始順に並べます。</p>
    {!cast.length && !available.length &&
      <p className="hint">話者を指定するには「キャラクター」でキャラと既定プリセットを登録してください。</p>}
  </>;
}
