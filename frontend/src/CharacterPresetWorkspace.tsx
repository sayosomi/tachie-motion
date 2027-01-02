import CharacterBlinkSettings, { type BlinkSave } from "./CharacterBlinkSettings";
import CharacterLibraryFiles from "./CharacterLibraryFiles";
import { presetUrl } from "./presetNavigation";
import { type Ref, useCallback, useImperativeHandle, useEffect, useLayoutEffect, useRef, useState } from "react";
import PresetWorkspace, { type InitialRegistration } from "./PresetWorkspace";
import type { PresetDraftStore } from "./presetDraftStorage";
import {
  CHARACTER_DRAFT_CATALOG_KEY, addCharacterDraftGroup, commitCharacterDraftCatalog,
  readCharacterDraftCatalog, removeCharacterDraftGroup, renameCharacterDraftGroup, selectCharacterDraftGroup,
  updateCharacterDraftGroup, type CatalogSnapshot, type CharacterDraftCatalog,
} from "./characterDraftCatalog";

export type CharacterEditorHandle = { confirmLeave: (register: boolean) => boolean };

type Props = {
  settings: boolean;
  projectBusy: boolean;
  onBlinkSaved: (change: BlinkSave) => void;
  ref: Ref<CharacterEditorHandle>;
  onFileBusy: (busy: boolean) => void;
  onSaving: (saving: boolean) => void;
  onRestoring: (pending: boolean) => void;
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function CharacterPresetWorkspace(props: Props) {
  const [initial, setInitial] = useState<InitialRegistration>({ pending: true, failed: false, draft: null });
  const fileLock = useRef(false);
  const [fileBusy, setFileBusy] = useState(false);
  // A late read from an unmounted editor must not unlock a newer session.
  useLayoutEffect(() => {
    props.onFileBusy(fileBusy);
    return () => props.onFileBusy(false);
  }, [fileBusy, props.onFileBusy]);
  const initialRevision = useRef(0);
  const reportInitial = useCallback((state: InitialRegistration) => {
    initialRevision.current++;
    setInitial(state);
    props.onRestoring(!!state.restoring);
  }, [props.onRestoring]);
  const snapshotRef = useRef<CatalogSnapshot | null>(null);
  const ownsLock = useRef(false);
  const generation = useRef(0);
  const [snapshot, setSnapshot] = useState<CatalogSnapshot | null>(null);
  const [access, setAccess] = useState<"loading" | "ready" | "unavailable">("loading");
  const [error, setError] = useState("");
  const [form, setForm] = useState<"add" | "rename" | null>(null);
  const [name, setName] = useState("");

  useEffect(() => {
    let disposed = false;
    let release: (() => void) | undefined;
    const abort = new AbortController();
    if (!navigator.locks) {
      setAccess("unavailable");
      setError("このブラウザはキャラ別プリセットの排他編集に対応していません。");
      return;
    }
    // All new-catalog writers in the UI take the same origin-scoped Web Lock.
    // An old editor callback also checks the selection generation before write.
    void navigator.locks.request(CHARACTER_DRAFT_CATALOG_KEY,
      { mode: "exclusive", signal: abort.signal }, async () => {
        if (disposed) return;
        try {
          let loaded = readCharacterDraftCatalog(localStorage);
          const first = loaded.catalog.groups[0];
          if (first && !loaded.catalog.selectedId) {
            loaded = commitCharacterDraftCatalog(localStorage, loaded.raw,
              selectCharacterDraftGroup(loaded.catalog, first.id));
          }
          ownsLock.current = true;
          snapshotRef.current = loaded;
          setSnapshot(loaded);
          setAccess("ready");
          await new Promise<void>((resolve) => { release = resolve; });
        } catch (failure) {
          if (!disposed) {
            setError("キャラ別保存を開けません：" + message(failure));
            setAccess("unavailable");
          }
        } finally {
          ownsLock.current = false;
        }
      }).catch((failure: unknown) => {
        if (!disposed) {
          setError("キャラ別保存の編集ロックを取得できません：" + message(failure));
          setAccess("unavailable");
        }
      });
    return () => {
      disposed = true;
      ownsLock.current = false;
      abort.abort();
      release?.();
    };
  }, []);

  function current(): CatalogSnapshot {
    const value = snapshotRef.current;
    if (!ownsLock.current || !value) throw new Error("キャラ別保存の編集ロックがありません");
    if (localStorage.getItem(CHARACTER_DRAFT_CATALOG_KEY) !== value.raw) {
      throw new Error("キャラ別保存が外部で更新されました。再読み込みしてください");
    }
    return value;
  }

  function commit(next: CharacterDraftCatalog, replacing = false) {
    const previous = current();
    const updated = commitCharacterDraftCatalog(localStorage, previous.raw, next);
    // Storage is committed. A browser history error must not roll back the UI.
    snapshotRef.current = updated;
    setSnapshot(updated);
    setError("");
    if (replacing || previous.catalog.selectedId !== updated.catalog.selectedId) {
      generation.current++;
      const url = new URL(location.href);
      if (!url.searchParams.has("preset")) return;
      try {
        history.replaceState(null, "", presetUrl(null, null));
      } catch {
        setError("変更は保存しましたが、URLを更新できませんでした。以前の詳細URLは使用しないでください。");
      }
    }
  }

  function change(action: (catalog: CharacterDraftCatalog) => CharacterDraftCatalog): boolean {
    try {
      commit(action(current().catalog));
      return true;
    } catch (failure) {
      setError(message(failure));
      return false;
    }
  }

  const selected = snapshot?.catalog.groups.find((group) => group.id === snapshot.catalog.selectedId);
  const scope = selected?.id;
  const scopeGeneration = generation.current;
  function scopedSnapshot() {
    const value = current();
    if (!scope || scopeGeneration !== generation.current || value.catalog.selectedId !== scope) {
      throw new Error("編集中のキャラが切り替わりました。古い編集結果は反映しません");
    }
    const group = value.catalog.groups.find((entry) => entry.id === scope);
    if (!group) throw new Error("キャラが見つかりません");
    return { value, group };
  }
  const draftStore: PresetDraftStore | undefined = scope ? {
    read: () => scopedSnapshot().group.draft,
    write: (draft) => {
      const { value } = scopedSnapshot();
      commit(updateCharacterDraftGroup(value.catalog, scope, draft));
    },
  } : undefined;

  function confirmDiscardPendingName(): boolean {
    if (!form) return true;
    const committedName = form === "rename" ? selected?.name ?? "" : "";
    return name === committedName ||
      window.confirm("未確定のキャラ名を破棄して操作を続けますか？");
  }

  useImperativeHandle(props.ref, () => ({
    confirmLeave(register) {
      if (!confirmDiscardPendingName()) return false;
      setForm(null);
      // A first PSD opened directly also needs a stable ID for speaker assignment.
      if (register && snapshot?.raw === null && !initial.pending && initial.draft?.collection.defaultId) {
        try {
          commit(librarySnapshot());
        } catch (failure) {
          setError(message(failure));
          return window.confirm(`キャラを自動登録できませんでした。
${message(failure)}
このキャラを追加せずにセリフへ移りますか？`);
        }
      }
      return true;
    },
  }));

  function startForm(mode: "add" | "rename") {
    if (form === mode || !confirmDiscardPendingName()) return;
    setName(mode === "rename" ? selected?.name ?? "" : "");
    setForm(mode);
    setError("");
  }

  function switchGroup(id: string) {
    if (snapshot?.catalog.selectedId === id || !confirmDiscardPendingName()) return;
    if (change((catalog) => selectCharacterDraftGroup(catalog, id))) {
      setName("");
      setForm(null);
    }
  }

  function removeSelected() {
    if (!selected || form) return;
    const count = selected.draft?.collection.items.length ?? 0;
    if (!window.confirm(
      `「${selected.name}」とプリセット${count}件をこのブラウザから削除しますか？\n` +
      "この操作は元に戻せません。立ち絵の原本、保存済みJSON、制作中のプロジェクトには影響しません。",
    )) return;
    change(catalog => removeCharacterDraftGroup(catalog, selected.id));
  }

  const registeringFirst = form === "add" && snapshot?.raw === null;
  const waiting = registeringFirst && initial.pending;

  function submit() {
    if (waiting) return;
    if (registeringFirst && initial.failed && !window.confirm(
      "前回の編集を復元できませんでした。空のキャラを登録すると前回の編集に戻れません。登録を続けますか？",
    )) return;
    const ok = change((catalog) => {
      if (form === "rename" && scope) return renameCharacterDraftGroup(catalog, scope, name);
      if (form !== "add") throw new Error("キャラ追加操作が不正です");
      return addCharacterDraftGroup(catalog, crypto.randomUUID(), name,
        registeringFirst ? initial.draft : null);
    });
    if (ok) {
      if (registeringFirst) setInitial({ pending: false, failed: false, draft: null });
      setName("");
      setForm(null);
    }
  }

  const revision = initialRevision.current;
  function librarySnapshot(): CharacterDraftCatalog {
    const { catalog, raw } = current();
    if (raw !== null || !initial.draft) return catalog;
    const name = initial.draft.path.split("/").pop()?.replace(/\.psd$/i, "").trim() || "キャラ1";
    return addCharacterDraftGroup(catalog, crypto.randomUUID(), name, initial.draft);
  }

  function registerFirstSaved(catalog: CharacterDraftCatalog) {
    if (snapshot?.raw !== null) return;
    if (current() !== snapshot || revision !== initialRevision.current) {
      throw new Error("保存中に編集内容が変わりました。現在の編集を保持しました。");
    }
    commit(catalog);
    setInitial({ pending: false, failed: false, draft: null });
  }

  function replaceLibrary(next: CharacterDraftCatalog) {
    if (!ownsLock.current) return false;
    if (current() !== snapshot || revision !== initialRevision.current) {
      throw new Error("読込み中に編集内容が変更されたため、反映を中止しました。");
    }
    if ((snapshot.catalog.groups.length || initial.draft || initial.failed) &&
        !window.confirm(`現在の全キャラを${next.groups.length}人分のキャラクター設定JSONで置き換えますか？この操作は元に戻せません。`)) {
      return false;
    }
    commit(next, true);
    setInitial({ pending: false, failed: false, draft: null });
    return true;
  }

  return <div className={props.settings ? "app timing-settings" : "studio"}>
    {!props.settings && <section className="panel character-preset-groups" aria-label="キャラクター切替">
      <div className="panel-heading">
        <h2>キャラクター</h2>
        <div className="input-row">
          <button type="button" className="secondary" disabled={fileBusy || access !== "ready"}
            onClick={() => startForm("add")}>＋ キャラ追加</button>
          {scope && <button type="button" className="secondary" disabled={fileBusy || access !== "ready"}
            onClick={() => startForm("rename")}>キャラ名変更</button>}
          {scope && <button type="button" className="secondary" disabled={fileBusy || !!form || access !== "ready"}
            onClick={removeSelected}>キャラを削除</button>}
        </div>
      </div>
      {access === "loading" && <p className="hint">キャラ別設定の編集ロックを確認中です。別タブで編集中の場合は、そのタブを閉じてください。</p>}
      {!!snapshot?.catalog.groups.length && <div className="input-row" role="group" aria-label="編集するキャラ">
        {snapshot.catalog.groups.map((group) => <button type="button" key={group.id} disabled={fileBusy}
          aria-label={group.name} aria-pressed={group.id === scope}
          onClick={() => switchGroup(group.id)}>
            <span className="avatar">{Array.from(group.name)[0]}</span>
            <span>{group.name}</span><small>{group.draft?.collection.items.length ?? 0}</small>
          </button>)}
      </div>}
      {form && <form className="input-row" onSubmit={(event) => { event.preventDefault(); submit(); }}>
        {waiting && <span className="hint">立ち絵の読み込みが終わると登録できます。</span>}
        {registeringFirst && !waiting && initial.draft &&
          <span className="hint">編集中のプリセットもこのキャラに登録します。</span>}
        <label>キャラ名
          <input aria-label="キャラ管理の名前" value={name}
            onChange={(event) => setName(event.target.value)} required />
        </label>
        <button type="submit" disabled={waiting || !name.trim()}>確定</button>
        <button type="button" className="secondary" onClick={() => setForm(null)}>キャンセル</button>
      </form>}
      {error && <p role="alert" className="hint warning">{error}</p>}
      {access === "ready" && !scope && !form &&
        <p className="hint">「＋ キャラ追加」で名前を登録してから、キャラごとにPSDまたはPNGフォルダを読み込めます。</p>}
    </section>}
    {props.settings && <>
      <h2>キャラクター共通の瞬き</h2>
      <p className="hint">時間はキャラごとに全表情で共通です。瞬きのオン・オフは表情ごとに変更できます。保存すると出演中の同じキャラにも反映します。初期値に戻すと、間隔6秒・閉眼0.12秒・揺らぎ±0.5秒・最初の瞬き3秒をすぐに保存します。</p>
      {error && <p role="alert" className="warning">{error}</p>}
      {access === "loading" && <p>キャラクターを確認中…</p>}
      {access === "ready" && snapshot && snapshot.raw !== null &&
        <CharacterBlinkSettings groups={snapshot.catalog.groups} change={change}
          disabled={props.projectBusy} onSaved={props.onBlinkSaved} />}
    </>}
    {!props.settings && access === "ready" && snapshot && <CharacterLibraryFiles
      disabled={!!form || (snapshot.raw === null && initial.pending)}
      canSave={!!snapshot.catalog.groups.length || !!initial.draft}
      begin={saving => {
        if (fileLock.current) return false;
        fileLock.current = true;
        if (saving) props.onSaving(true);
        setFileBusy(true);
        return true;
      }}
      finish={saving => {
        fileLock.current = false;
        setFileBusy(false);
        if (saving) props.onSaving(false);
      }}
      snapshot={librarySnapshot} onSaved={registerFirstSaved} restore={replaceLibrary} />}
    {access === "ready" && ((!props.settings && scope) || snapshot?.raw === null) &&
      <PresetWorkspace settings={props.settings} key={scopeGeneration}
      onInitialRegistration={snapshot?.raw === null ? reportInitial : undefined}
      characterName={selected?.name}
      characterId={scope ?? null} draftStore={draftStore} />}
  </div>;
}
