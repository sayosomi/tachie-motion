import { useProductionLab } from "./useProductionLab";
import { useState } from "react";
import ProductionMatrix, { type Speakers } from "./ProductionMatrix";
import ProductionAudio from "./ProductionAudio";
import {
  type CharacterWavAnimation, type NextProjectFile,
  resolveWaitPreset, resolveWaitSeconds,
} from "./multiProjectFile";
import { wavFilename } from "./utteranceItems";
import { MAX_PRESET_CHANGE_POINTS } from "./presetChangePoints";

type Props = {
  speakers: Speakers;
  active: boolean;
  project: NextProjectFile;
  disabled: boolean;
  onSelectWav: (id: string) => void;
  onEdit: (next: NextProjectFile) => boolean;
};

function changeAnimation(
  project: NextProjectFile, characterId: string, wavId: string,
  update: (old: CharacterWavAnimation) => CharacterWavAnimation,
): NextProjectFile {
  return { ...project, characters: project.characters.map((character) =>
    character.id !== characterId ? character : {
      ...character, animations: character.animations.map((entry) =>
        entry.wavId === wavId ? update(entry) : entry),
    }) };
}

export default function ProductionWavEditor({ active, speakers, project, disabled, onSelectWav, onEdit }: Props) {
  const current = project.wavs.find((entry) => entry.id === project.selectedWavId);
  const [characterId, setCharacterId] = useState<string>();
  const focused = project.characters.find(c => c.id === characterId)
    ?? project.characters.find(c => c.id === current?.speakerId) ?? project.characters[0];

  const lab = useProductionLab(active && current?.speakerId ? current : undefined);

  function setWaitPreset(charId: string, wavId: string, presetId: string) {
    onEdit({
      ...project,
      characters: project.characters.map((character) =>
        character.id !== charId ? character : {
          ...character,
          waitOverrides: [
            ...character.waitOverrides.filter((entry) => entry.wavId !== wavId),
            ...(presetId ? [{ wavId, presetId }] : []),
          ],
        }),
    });
  }

  function setOpeningEnabled(enabled: boolean) {
    onEdit({
      ...project,
      openingWait: { ...project.openingWait,
        enabled, secondsOverride: enabled ? project.openingWait.secondsOverride : null },
      characters: enabled ? project.characters : project.characters.map((character) =>
        ({ ...character, openingWaitPresetId: null })),
    });
  }

  return <section aria-label="共通WAVとキャラ別設定">
    <details className="opening">
      <summary>冒頭の待機　<small>{project.openingWait.enabled ? resolveWaitSeconds(project, null) + " 秒" : "なし"}</small></summary>
      <label><input type="checkbox" aria-label="冒頭のセリフ間隔あり"
        checked={project.openingWait.enabled} disabled={disabled}
        onChange={(event) => setOpeningEnabled(event.target.checked)} />冒頭に待機を入れる</label>
      {project.openingWait.enabled && <>
        <div className="input-row">
          <span>秒数：{resolveWaitSeconds(project, null)}秒</span>
          <label title="個別秒数">
            <input aria-label="冒頭の個別秒数" inputMode="decimal" disabled={disabled}
              key={project.openingWait.secondsOverride ?? "opening-default"}
              defaultValue={project.openingWait.secondsOverride ?? ""}
              placeholder="基本値を使用" onBlur={({ currentTarget: input }) => {
                if (!onEdit({
                  ...project, openingWait: { ...project.openingWait, secondsOverride: input.value || null },
                })) input.value = project.openingWait.secondsOverride ?? "";
              }} />
          </label>
          <button type="button" className="secondary" disabled={disabled ||
            project.openingWait.secondsOverride === null}
            onClick={() => onEdit({ ...project, openingWait: {
              ...project.openingWait, secondsOverride: null } })}>
            基本値に戻す（冒頭）
          </button>
        </div>
        {project.characters.map((character) => <label key={character.id}>
          {character.name} の冒頭プリセット
          <select aria-label={"冒頭プリセット: " + character.id} disabled={disabled}
            value={character.openingWaitPresetId ?? ""}
            onChange={(event) => onEdit({ ...project,
              characters: project.characters.map((entry) =>
                entry.id === character.id ?
                  { ...entry, openingWaitPresetId: event.target.value || null } : entry),
            })}>
            <option value="">キャラ既定に連動</option>
            {character.profile.collection.items.map((preset) =>
              <option key={preset.id} value={preset.id}>{preset.name}</option>)}
          </select>
        </label>)}
      </>}
    </details>
    {!!project.wavs.length && <ProductionMatrix speakers={speakers} project={project} disabled={disabled}
      characterId={focused?.id} onSelectWav={onSelectWav} onEdit={onEdit} onFocusCharacter={setCharacterId}
      onPreset={(wavId, id, presetId) => {
        const next = changeAnimation(project, id, wavId, old => ({ ...old, presetId }));
        if (onEdit({ ...next, selectedWavId: wavId })) setCharacterId(id);
      }} />}
    {!current && <p className="hint">WAVを登録すると、キャラごとのプリセットと変更点を編集できます。</p>}
    {current && <div className="project-edit-section">
      <h2>選択したWAV：{wavFilename(current.wavPath)}</h2>
      {active && <ProductionAudio key={JSON.stringify([current.id, current.wavPath, current.wav.source_identity])}
        item={current} disabled={disabled} />}
      {project.characters.length > 1 && <div className="cast-tabs" role="group" aria-label="演出を編集するキャラ">
        {project.characters.map(c => <button key={c.id} type="button" disabled={disabled}
          aria-pressed={focused?.id === c.id} onClick={() => setCharacterId(c.id)}>
          {c.name}
        </button>)}
      </div>}
      {project.characters.map((character) => {
        if (character !== focused) return null;
        const animation = character.animations.find((entry) => entry.wavId === current.id);
        if (!animation) return null;
        const presets = character.profile.collection.items;
        const presetOptions = presets.map((preset) =>
          <option key={preset.id} value={preset.id}>{preset.name}</option>);
        const currentOverride = character.waitOverrides.find((entry) => entry.wavId === current.id);
        return <section key={character.id} data-production-character-id={character.id}>
          <h3>{character.name} — {character.id === current.speakerId ? "話者" : "聞き手"}</h3>
          <div className="input-row">
            <label>口パク方式
              <select aria-label={"口パク: " + character.id}
                value={current.speakerId === character.id ?
                  animation.lipModeOverride ?? "auto" : "none"}
                disabled={disabled || current.speakerId !== character.id}
                onChange={(event) => onEdit(changeAnimation(
                  project, character.id, current.id, (old) => ({
                    ...old, lipModeOverride: event.target.value === "auto" ? null :
                      event.target.value as NonNullable<CharacterWavAnimation["lipModeOverride"]>,
                  })))}>
                <option value="auto">自動（LAB判定）</option>
                <option value="none">なし</option>
                <option value="open">open</option>
                <option value="aiueo" disabled={lab?.status !== "valid"}>aiueo</option>
              </select>
            </label>
            {current.speakerId === character.id && <small>
              {!lab ? "LAB確認中…" : lab.status === "valid" ? "LABあり · 自動時はaiueo" :
                lab.status === "missing" ? "LABなし · 自動時はopen" :
                lab.status === "invalid" ? "LABが不正です · " + (lab.reason ?? "") : "LABを確認できません"}
            </small>}
          </div>
          <div className="project-edit-section">
            <span>プリセット変更点（PCMサンプル位置）</span>
            <button type="button" className="secondary"
              disabled={disabled || current.wav.samples < 2 ||
                animation.presetChanges.length >= current.wav.samples - 1 ||
                animation.presetChanges.length >= MAX_PRESET_CHANGE_POINTS}
              onClick={() => {
                const used = new Set(animation.presetChanges.map((point) => point.sample));
                let sample = Math.max(1, Math.floor(current.wav.samples / 2));
                while (used.has(sample) && sample < current.wav.samples - 1) sample++;
                if (used.has(sample)) {
                  sample = 1;
                  while (used.has(sample)) sample++;
                }
                onEdit(changeAnimation(project, character.id, current.id, (old) => ({
                  ...old,
                  presetChanges: [...old.presetChanges,
                    { sample, presetId: old.presetId }].sort((a, b) => a.sample - b.sample),
                })));
              }}>＋ 変更点</button>
            {animation.presetChanges.map((point) => <div className="input-row"
              key={point.sample} data-production-change-sample={point.sample}>
              <label>サンプル位置
                <input aria-label={"変更点位置: " + character.id + ":" + point.sample}
                  type="number" min={1} max={current.wav.samples - 1} step={1}
                  value={point.sample} disabled={disabled}
                  onChange={(event) => {
                    const sample = Number(event.target.value);
                    onEdit(changeAnimation(project, character.id, current.id, (old) => ({
                      ...old, presetChanges: old.presetChanges.map((entry) =>
                        entry.sample === point.sample ? { ...entry, sample } : entry)
                        .sort((a, b) => a.sample - b.sample),
                    })));
                  }} />
              </label>
              <select aria-label={"変更先: " + character.id + ":" + point.sample}
                value={point.presetId} disabled={disabled}
                onChange={(event) => onEdit(changeAnimation(
                  project, character.id, current.id, (old) => ({
                    ...old, presetChanges: old.presetChanges.map((entry) =>
                      entry.sample === point.sample ?
                        { ...entry, presetId: event.target.value } : entry),
                  })))}>
                {presetOptions}
              </select>
              <button type="button" className="secondary" disabled={disabled}
                aria-label={"変更点削除: " + character.id + ":" + point.sample}
                onClick={() => onEdit(changeAnimation(
                  project, character.id, current.id, (old) => ({
                    ...old, presetChanges: old.presetChanges.filter((entry) =>
                      entry.sample !== point.sample),
                  })))}>削除</button>
            </div>)}
          </div>
          {current.waitAfter && <div className="input-row">
            <label>待機プリセット
              <select aria-label={"待機プリセット: " + character.id}
                disabled={disabled} value={currentOverride?.presetId ?? ""}
                onChange={(event) => setWaitPreset(character.id, current.id, event.target.value)}>
                <option value="">キャラ既定に連動</option>
                {presetOptions}
              </select>
            </label>
            <span className="hint">実際の待機表示：
              {presets.find((preset) => preset.id === resolveWaitPreset(
                project, character.id, current.id))?.name ?? "なし"}
            </span>
          </div>}
        </section>;
      })}
    </div>}
  </section>;
}
