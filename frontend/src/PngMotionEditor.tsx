import { useState } from "react";
import type { Layer } from "./LayerTree";
import type { UnifiedPreset } from "./presetModel";
import { suggestMotion, type PngMotion } from "./pngMotion";

type Props = {
  layers: Layer[];
  preset: UnifiedPreset;
  onChange: (motion?: PngMotion) => void;
};

function IntervalField({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [draft, setDraft] = useState<string>();
  const invalid = draft !== undefined && (!Number.isInteger(Number(draft)) || +draft < 1 || +draft > 60000);
  return <>
    <label className="png-interval">切り替え間隔
      <input type="number" min={1} max={60000} step={1} aria-label="切り替え間隔（ms）"
        value={draft ?? value} aria-invalid={invalid}
        onChange={e => {
          const n = e.target.valueAsNumber;
          setDraft(e.target.value);
          if (Number.isInteger(n) && n >= 1 && n <= 60000) onChange(n);
        }}
        onBlur={() => setDraft(undefined)}
        onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} />
      ms <small>（{value / 1000} 秒）</small>
    </label>
    {invalid && <small className="warning" role="alert">1～60000の整数で指定してください。現在は {value} ms です。</small>}
  </>;
}

export default function PngMotionEditor({ preset, layers, onChange }: Props) {
  const motion = preset.pngMotion;
  const paths = motion?.paths ?? [];
  const unused = layers.filter(l => !paths.includes(l.path));
  function select(index: number, path: string) {
    if (!motion) return;
    const next = [...paths];
    const other = paths.indexOf(path);
    if (other >= 0) next[other] = paths[index];
    next[index] = path;
    onChange({ ...motion, paths: next });
  }
  const options = (rows: Layer[]) => rows.map(l => <option key={l.path} value={l.path}>{l.name}</option>);
  const talk = motion?.kind === "talk";
  return <>
    <div className="preset-role-tabs png-modes" role="group" aria-label="PNGの動き">
      <button type="button" aria-pressed={!motion} onClick={() => { if (motion) onChange(); }}>静止画</button>
      {(["loop", "talk"] as const).map(kind => <button type="button" key={kind}
        aria-pressed={motion?.kind === kind} disabled={layers.length < 2}
        onClick={() => { if (kind !== motion?.kind) onChange(suggestMotion(kind, preset, layers)); }}>
        {kind === "loop" ? "ループ" : "おしゃべり"}
      </button>)}
    </div>
    {motion ? <>
      <p className="hint">{talk
        ? "声が続く間は2枚目から交互に表示します。無音・聞き手・待機中は1枚目に戻ります。"
        : "上から順に繰り返します。聞き手や待機中も動きます。"}</p>
      <div className="png-frames">
        {paths.map((path, i) => <div key={i} className="png-frame">
          <label>{talk ? i === 0 ? "通常" : "差分" : i + 1}
            <select aria-label={talk ? i === 0 ? "通常のPNG" : "差分のPNG" : (i + 1) + "枚目のPNG"}
              value={path} onChange={e => select(i, e.target.value)}>{options(layers)}</select>
          </label>
          {i > 0 && <button type="button" aria-label={talk ? "2枚を入れ替える" : (i + 1) + "枚目を上へ"}
            onClick={() => select(i - 1, path)}>{talk ? "入れ替え" : "↑"}</button>}
          {!talk && paths.length > 2 && <button type="button" aria-label={(i + 1) + "枚目を外す"}
            onClick={() => onChange({ ...motion, paths: paths.filter(p => p !== path) })}>×</button>}
        </div>)}
      </div>
      {!talk && unused.length > 0 && <select className="png-add" aria-label="ループに画像を追加"
        value="" onChange={e => select(paths.length, e.target.value)}>
        <option value="" disabled>＋ 画像を追加</option>{options(unused)}
      </select>}
      <IntervalField value={motion.intervalMs} onChange={intervalMs => onChange({ ...motion, intervalMs })} />
      {motion.intervalMs < 42 && <p className="hint">書き出しでは各画像を最低1フレーム表示します。</p>}
      {unused.length > 0 && <p className="hint png-fixed">いつも重ねるPNG（任意）</p>}
    </> : <p className="hint">表示するPNGにチェックを入れます。複数選ぶと、一覧の下にある画像ほど手前に重なります。</p>}
  </>;
}
