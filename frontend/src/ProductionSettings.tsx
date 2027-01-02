import { isTimeline } from "./timelinePlacement";
import type { Dispatch, SetStateAction } from "react";
import ProductionCharacterNameField from "./ProductionCharacterNameField";
import { removeProductionCharacter } from "./multiProjectEditing";
import { resolveWaitSeconds, type NextProjectFile } from "./multiProjectFile";

type Props = {
  project: NextProjectFile;
  busy: boolean;
  setProject: Dispatch<SetStateAction<NextProjectFile>>;
  edit: (project: NextProjectFile) => boolean;
};

export default function ProductionSettings({ project, busy, setProject, edit }: Props) {
  const fixed = isTimeline(project);
  function setOpeningEnabled(enabled: boolean) {
    edit({
      ...project,
      openingWait: { ...project.openingWait,
        enabled, secondsOverride: enabled ? project.openingWait.secondsOverride : null },
      characters: enabled ? project.characters : project.characters.map((character) =>
        ({ ...character, openingWaitPresetId: null })),
    });
  }

  return <div className="production-settings">
    <section className="shared panel">
      <h2>制作設定　<small>{project.naming.projectName}　·　{project.fps} fps　·　{fixed ? "タイムラインモード（配置固定）" : "間隔 " + project.waitSeconds + " 秒"}</small></h2>

      <div className="input-row">
        <label>プロジェクト名
          <input aria-label="制作プロジェクト名" disabled={busy}
            value={project.naming.projectName}
            onChange={(event) => setProject((current) => ({
              ...current, naming: { ...current.naming, projectName: event.target.value },
            }))} />
        </label>
        <label>FPS
          <select aria-label="制作FPS" disabled={busy || fixed} value={project.fps}
            onChange={(event) => edit({ ...project,
              fps: Number(event.target.value) as NextProjectFile["fps"] })}>
            <option value={24}>24</option>
            <option value={30}>30</option>
            <option value={60}>60</option>
          </select>
        </label>
        <label>基本セリフ間隔（秒）
          <input aria-label="共通待機秒数" disabled={busy || fixed}
            inputMode="decimal" value={project.waitSeconds}
            onChange={(event) => setProject((current) => ({
              ...current, waitSeconds: event.target.value,
            }))} />
        </label>
        <label>書き出し解像度
          <select aria-label="書き出し解像度" disabled={busy}
            value={project.exportResolution}
            onChange={(event) => edit({
              ...project,
              exportResolution: event.target.value as NextProjectFile["exportResolution"],
            })}>
            <option value="original">原寸</option>
            <option value="half">1/2</option>
            <option value="quarter">1/4</option>
          </select>
        </label>
      </div>
    </section>

    <section className="opening panel">
      <h2>冒頭の待機　<small>{project.openingWait.enabled ? resolveWaitSeconds(project, null) + " 秒" : "なし"}</small></h2>
      <label><input type="checkbox" aria-label="冒頭のセリフ間隔あり"
        checked={project.openingWait.enabled} disabled={busy || fixed}
        onChange={(event) => setOpeningEnabled(event.target.checked)} />冒頭に待機を入れる</label>
      {project.openingWait.enabled && <>
        <div className="input-row">
          <span>秒数：{resolveWaitSeconds(project, null)}秒</span>
          <label title="個別秒数">
            <input aria-label="冒頭の個別秒数" inputMode="decimal" disabled={busy || fixed}
              key={project.openingWait.secondsOverride ?? "opening-default"}
              defaultValue={project.openingWait.secondsOverride ?? ""}
              placeholder="基本値を使用" onBlur={({ currentTarget: input }) => {
                if (!edit({
                  ...project, openingWait: { ...project.openingWait, secondsOverride: input.value || null },
                })) input.value = project.openingWait.secondsOverride ?? "";
              }} />
          </label>
          <button type="button" className="secondary" disabled={busy || fixed ||
            project.openingWait.secondsOverride === null}
            onClick={() => edit({ ...project, openingWait: {
              ...project.openingWait, secondsOverride: null } })}>
            基本値に戻す（冒頭）
          </button>
        </div>
        {project.characters.map((character) => <label key={character.id}>
          {character.name} の冒頭プリセット
          <select aria-label={"冒頭プリセット: " + character.id} disabled={busy}
            value={character.openingWaitPresetId ?? ""}
            onChange={(event) => edit({ ...project,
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
    </section>
      {!!project.characters.length && <section className="cast panel">
        <h2>出演キャラの設定</h2>
      {project.characters.map((character) => <div key={character.id}
        data-production-character={character.id}>
        <div className="input-row">
          <label>キャラ名
            <ProductionCharacterNameField
              key={character.id}
              characterId={character.id} name={character.name} disabled={busy}
              onCommit={(name) => edit({
                ...project, characters: project.characters.map((entry) =>
                  entry.id === character.id ? { ...entry, name } : entry),
              })} />
          </label>
          <label>既定プリセット
            <select aria-label={"既定プリセット: " + character.id}
              value={character.profile.collection.defaultId ?? ""}
              disabled={busy}
              onChange={(event) => edit({
                ...project,
                characters: project.characters.map((entry) =>
                  entry.id === character.id ? {
                    ...entry, profile: {
                      ...entry.profile, collection: {
                        ...entry.profile.collection, defaultId: event.target.value,
                      },
                    },
                  } : entry),
              })}>
              {character.profile.collection.items.map((preset) =>
                <option key={preset.id} value={preset.id}>{preset.name}</option>)}
            </select>
          </label>
          <button type="button" className="secondary" disabled={busy}
            aria-label={"キャラ登録を削除: " + character.id}
            onClick={() => {
              if (window.confirm("このキャラの演出設定を削除しますか？参照するWAVの話者は「キャラなし」になります。元の立ち絵・JSONは削除しません。")) {
                edit(removeProductionCharacter(project, character.id));
              }
            }}>登録を削除</button>
        </div>
        <p className="hint">{character.profile.source.path}</p>
      </div>)}
      </section>}
  </div>;
}
