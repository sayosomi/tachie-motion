import { isTimeline } from "./timelinePlacement";
import { flushSync } from "react-dom";
import type { BlinkSave } from "./CharacterBlinkSettings";
import ProductionExport from "./ProductionExport";
import { expressionUpdates } from "./productionExpressions";
import { addLibraryCharacter, assertCurrentLibrary, inferSpeakers, unassigned } from "./productionSpeakers";
import { useLayoutEffect, useRef, useState } from "react";
import ProductionLibrary, { useProductionLibrary } from "./ProductionLibrary";
import type { CatalogSnapshot } from "./characterDraftCatalog";
import NativeFilePicker from "./NativeFilePicker";
import TimelineImport from "./TimelineImport";
import ProductionSettings from "./ProductionSettings";
import ProductionProjectFiles from "./ProductionProjectFiles";
import ProductionWavEditor from "./ProductionWavEditor";
import {
  addProductionWavs, checkedProductionEdit,
  initialProductionProject,
} from "./multiProjectEditing";
import { fitsProjectFile, type NextProjectFile } from "./multiProjectFile";
import type { WavData } from "./utteranceItems";

async function inspect<T>(kind: "psd" | "wav", path: string): Promise<T> {
  const response = await fetch("/api/" + kind, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  });
  const value = await response.json() as T & { detail?: string };
  if (!response.ok) throw new Error(value.detail || "HTTP " + response.status);
  return value;
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function withSpeaker(project: NextProjectFile, wavId: string, speakerId: string | null): NextProjectFile {
  return { ...project, selectedWavId: wavId, wavs: project.wavs.map(wav =>
    wav.id === wavId ? { ...wav, speakerId, speakerManual: true } : wav) };
}

export default function ProductionWorkspace({
  onProjectBusyChange, active, settings, openSettings, blinkSave,
}: { blinkSave?: BlinkSave; active: boolean; settings: boolean; openSettings: () => void; onProjectBusyChange: (busy: boolean) => void }) {
  const [revision, setRevision] = useState<string>();
  const [project, setProject] = useState<NextProjectFile>(initialProductionProject);
  const library = useProductionLibrary(active, project.characters, settings);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  // Successful JSON import starts a new project generation. A Finder reply
  // initiated for an older generation cannot write into the new project.
  const projectEpoch = useRef(0);
  const timelineEpoch = useRef(0);
  const pickerEpoch = useRef<number | null>(null);
  const [wavPath, setWavPath] = useState("");
  const [blinkResult, setBlinkResult] = useState<{ ok: boolean; text: string }>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  function lock(active: boolean) {
    locked.current = active;
    setBusy(active);
    onProjectBusyChange(active);
  }
  function begin(): boolean {
    if (locked.current) return false;
    lock(true);
    setStatus("");
    setError("");
    return true;
  }

  function beginPicker(): boolean {
    if (!begin()) return false;
    pickerEpoch.current = projectEpoch.current;
    return true;
  }
  function isCurrentPicker(): boolean {
    return pickerEpoch.current !== null && pickerEpoch.current === projectEpoch.current;
  }
  function finishPicker() {
    pickerEpoch.current = null;
    lock(false);
  }

  const rejectedEdit = useRef(false);
  function edit(next: NextProjectFile): boolean {
    if (locked.current) return false;
    try {
      setProject(checkedProductionEdit(next));
      setError("");
      return true;
    } catch (failure) {
      rejectedEdit.current = true;
      setError(reason(failure));
      return false;
    }
  }

  function projectForSave() {
    if (locked.current) return null;
    rejectedEdit.current = false;
    // Names and wait overrides commit on blur. Keep the picker in this key event.
    const focused = document.activeElement;
    if (focused instanceof HTMLInputElement) flushSync(() => focused.blur());
    return rejectedEdit.current ? null : latestProject.current;
  }

  const latestProject = useRef(project);
  useLayoutEffect(() => { latestProject.current = project; }, [project]);
  // Apply each explicit save once. Loading a different production later must
  // preserve that file’s snapshot, even when the cast contains the same IDs.
  useLayoutEffect(() => {
    if (!blinkSave) return;
    setBlinkResult(undefined);
    const current = latestProject.current;
    const actor = current.characters.find(c => c.id === blinkSave.id);
    if (!actor) return;
    const { source, collection } = actor.profile;
    if (source.path !== blinkSave.path || source.fingerprint !== blinkSave.fingerprint) {
      setBlinkResult({ ok: false, text: "PSDが異なるため、出演中の「" + actor.name + "」の瞬き時間は変更しませんでした。" });
      return;
    }
    const profile = { ...actor.profile, collection: { ...collection, blinkTiming: blinkSave.timing } };
    const next = { ...current, characters: current.characters.map(c => c === actor ? { ...c, profile } : c) };
    if (!fitsProjectFile(next)) {
      setBlinkResult({ ok: false, text: "制作JSONの容量上限を超えるため、出演キャラの瞬き時間を変更できませんでした。" });
      return;
    }
    setProject(next);
    setBlinkResult({ ok: true, text: "「" + actor.name + "」の瞬き時間をセリフにも反映しました。" });
  }, [blinkSave]);

  const lastCheck = useRef<{ snapshot: CatalogSnapshot; epoch: number } | null>(null);
  useLayoutEffect(() => {
    const snapshot = library.snapshot;
    const epoch = projectEpoch.current;
    if (!active || !snapshot || busy || locked.current ||
        (lastCheck.current?.snapshot === snapshot && lastCheck.current.epoch === epoch)) return;
    // Only the cast is checked. Unfinished naming fields must not invalidate a profile.
    const updates = expressionUpdates(project.characters, snapshot);
    const checked = { snapshot, epoch };
    if (!updates.length) {
      lastCheck.current = checked;
      return;
    }
    let cancelled = false;
    void (async () => {
      let next = project.characters;
      const failures: string[] = [];
      for (const update of updates) {
        try { next = await update(next); }
        catch (error) { failures.push(reason(error)); }
        if (cancelled) return;
      }
      if (locked.current) return;
      assertCurrentLibrary(snapshot);
      lastCheck.current = checked;
      const current = latestProject.current;
      if (current.characters !== project.characters) return;
      const candidate = { ...current, characters: next };
      if (!fitsProjectFile(candidate)) {
        setError("表情の追加で制作JSONが16 MBを超えるため、追加を見送りました。");
        return;
      }
      setProject(latest => latest === current ? candidate : latest);
      if (failures.length) setError("表情を追加できませんでした。" + failures.join("　"));
    })().catch(error => { if (!cancelled) setError(reason(error)); });
    return () => { cancelled = true; };
  }, [active, busy, library.snapshot, project.characters, projectEpoch.current]);

  const fixed = isTimeline(project);
  const pendingSpeakers = project.wavs.filter(unassigned);

  async function applySpeakers(next: NextProjectFile, targets: NextProjectFile["wavs"], prefix: string) {
    const result = await inferSpeakers(next, library.snapshot, targets);
    if (!fitsProjectFile(result.project)) throw new Error("制作JSONの容量上限を超えています。");
    setProject(result.project);
    setStatus(prefix + `話者を${result.count}件自動設定しました。`);
    if (result.failures.length) setError("一部のキャラを追加できませんでした。" + result.failures.join("　"));
  }

  async function fillSpeakers() {
    if (!begin()) return;
    try { await applySpeakers(project, pendingSpeakers, ""); }
    catch (failure) { setError(reason(failure)); }
    finally { lock(false); }
  }

  async function addWavs(paths: string[], fromFinder = false): Promise<boolean> {
    // From Finder, beginPicker already acquired the lock before /pick.
    if (fromFinder ? !isCurrentPicker() : !begin()) return false;
    let checking = "";
    try {
      const entries = [];
      for (const path of paths) {
        if (paths.length > 1) setStatus(`WAVを確認中　${entries.length + 1} / ${paths.length}`);
        checking = path.split("/").at(-1) ?? "";
        const wav = await inspect<WavData>("wav", path);
        if (fromFinder && !isCurrentPicker()) return false;
        entries.push({
          id: crypto.randomUUID(), wavPath: path, wav,
          speakerId: null, speakerManual: false,
          waitAfter: true, waitSecondsOverride: null,
        });
      }
      checking = "";
      await applySpeakers(addProductionWavs(project, entries), entries,
        paths.length === 1 ? "WAVを登録しました。" : `WAVを${paths.length}件登録しました。`);
      setWavPath("");
      return true;
    } catch (failure) {
      setStatus("");
      const source = checking ? checking + "　" : "";
      const note = paths.length > 1 ? " 今回の追加は取り消しました。" : "";
      setError("WAVを登録できません：" + source + reason(failure) + note);
      return false;
    } finally {
      if (!fromFinder) lock(false);
      // Finder keeps the same lock until onPickFinish, after its callback.
    }
  }

  function assign(wavId: string, speakerId: string | null) {
    if (speakerId && library.snapshot && library.available.some(group => group.id === speakerId)) {
      void addRegistered(library.snapshot, [speakerId], wavId);
    } else {
      edit(withSpeaker(project, wavId, speakerId));
    }
  }

  async function addRegistered(snapshot: CatalogSnapshot, ids: string[], wavId?: string) {
    if (!begin()) return;
    try {
      let next = project;
      for (const id of ids) next = await addLibraryCharacter(next, snapshot, id);
      assertCurrentLibrary(snapshot);
      if (wavId) next = checkedProductionEdit(withSpeaker(next, wavId, ids[0]));
      setProject(next);
      setStatus(`${ids.length}人のキャラを追加しました。`);
    } catch (failure) {
      setError("キャラクターを登録できません：" + reason(failure));
    } finally {
      lock(false);
    }
  }

  return <main className="app utterance-workspace production-workspace">
    <div className="production-title">
      <h1>{settings ? "設定" : "セリフ"} <small>{project.naming.projectName}</small></h1>
    <ProductionProjectFiles key={timelineEpoch.current} active={active} projectForSave={projectForSave} disabled={busy}
      onBusyChange={lock} onRestore={(next, link) => {
        setRevision(link);
        projectEpoch.current++;
        setBlinkResult(undefined);
        setProject(next);
        setWavPath("");
        setError("");
        setStatus("");
      }} />

    </div>
    <ProductionExport revision={revision} onRevision={setRevision} settings={settings} openSettings={openSettings} key={projectEpoch.current} project={project} disabled={busy}
      setFolder={outputDir => setProject(current => ({ ...current, outputDir }))}
      begin={begin} finish={() => lock(false)} />
    <div hidden={!settings}>
      <ProductionSettings key={projectEpoch.current} project={project} busy={busy}
        setProject={setProject} edit={edit} />
    </div>
    <div hidden={settings} className="dialogue-content">
    <section className="project-edit-section" aria-label="キャラクター設定">
      <h2>出演キャラ <small>{project.characters.length}</small></h2>
      {active && <ProductionLibrary library={library} busy={busy} characters={project.characters} onAdd={addRegistered} />}
    </section>

    <section className="project-edit-section" aria-label="WAV登録">
      <h2>{fixed ? "Resolveのタイムライン" : "WAVを追加"}</h2>
      {!fixed && <>
        <small>Finder が返した順に登録します。クリック順は保証されません。</small>
        <NativeFilePicker id="production-wav-path" kind="wav" multiple acceptDrop label="音声WAV"
          value={wavPath} disabled={busy}
          onPickStart={beginPicker} onPickFinish={finishPicker}
          onChange={(path) => { if (!locked.current) setWavPath(path); }}
          onSelected={(path) => addWavs([path], true)}
          onSelectedMany={paths => addWavs(paths, true)}
          onApply={() => { void addWavs([wavPath]); }} applyLabel="WAVを登録" />
      </>}
      <TimelineImport key={projectEpoch.current} project={project} library={library} busy={busy} begin={begin} finish={() => lock(false)}
        apply={next => {
          setProject(next);
          setStatus(`タイムラインからWAVを${next.wavs.length}件登録しました。`);
          projectEpoch.current++;
          timelineEpoch.current++;
          setRevision(undefined);
          setBlinkResult(undefined);
          setWavPath("");
        }} />
      {fixed && <button type="button" className="secondary" disabled={busy} onClick={() => {
        if (!window.confirm("セリフ・演出・待機をクリアし、通常モードで新しく始めますか？出演キャラを維持します。未保存の編集は失われます。")) return;
        const { openingWait } = initialProductionProject();
        if (edit({ ...project, openingWait, wavs: [], selectedWavId: null,
          characters: project.characters.map(c => ({ ...c, animations: [], waitOverrides: [], openingWaitPresetId: null })),
        })) {
          projectEpoch.current++;
          timelineEpoch.current++;
          setRevision(undefined);
          setStatus("通常モードに戻りました。");
        }
      }}>セリフをクリアして通常モードに戻る</button>}
      {!!pendingSpeakers.length && <button type="button" disabled={busy}
        title="手動指定した行は変更しません" onClick={() => void fillSpeakers()}>
        未割り当ての話者を判定（{pendingSpeakers.length}件）
      </button>}
    </section>
    <ProductionWavEditor speakers={{ available: library.available, assign }} active={active && !settings} key={projectEpoch.current} project={project} disabled={busy}
      onSelectWav={id => {
        // Focus can follow a wait field's blur in the same render batch.
        if (!locked.current) setProject(latest => latest.wavs.some(w => w.id === id)
          ? { ...latest, selectedWavId: id } : latest);
      }} onEdit={edit} />
    </div>
    {settings && blinkResult && <p role={blinkResult.ok ? "status" : "alert"}
      className={blinkResult.ok ? "hint" : "hint warning"}>{blinkResult.text}</p>}
    {status && <p role="status" className="hint">{status}</p>}
    {error && <p role="alert" className="hint warning">{error}</p>}
  </main>;
}
