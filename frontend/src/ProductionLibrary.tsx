import { useLayoutEffect, useState } from "react";
import { CHARACTER_DRAFT_CATALOG_KEY, readCharacterDraftCatalog, type CatalogSnapshot } from "./characterDraftCatalog";
import type { ProductionCharacter } from "./multiProjectFile";

type Props = {
  busy: boolean;
  characters: ProductionCharacter[];
  library: ReturnType<typeof useProductionLibrary>;
  onAdd: (snapshot: CatalogSnapshot, ids: string[]) => void;
};

function read() {
  try { return readCharacterDraftCatalog(localStorage); }
  catch { return null; }
}

export function useProductionLibrary(active: boolean, characters: ProductionCharacter[], settings: boolean) {
  const [snapshot, setSnapshot] = useState<CatalogSnapshot | null>(null);
  useLayoutEffect(() => {
    if (!active) { setSnapshot(null); return; }
    // Same-window saves (including first registration on leaving settings)
    // do not emit storage events. Preserve identity for unchanged PSD checks.
    const next = read();
    setSnapshot(old => old?.raw === next?.raw ? old : next);
    function refresh(event: StorageEvent) {
      if (!event.key || event.key === CHARACTER_DRAFT_CATALOG_KEY) setSnapshot(read());
    }
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [active, settings]);
  const groups = snapshot?.catalog.groups ?? [];
  const available = groups.filter(g => g.draft?.collection.defaultId && !characters.some(c => c.id === g.id));
  return { snapshot, groups, available };
}

export default function ProductionLibrary({ busy, characters, library, onAdd }: Props) {
  const [choice, setChoice] = useState("");
  const { snapshot, groups, available } = library;
  if (!snapshot) return <p role="alert">登録済みキャラを読み込めません。キャラクター画面を確認してください。</p>;
  if (!groups.length) return <p className="hint">「キャラクター」でキャラを追加するか、全キャラ設定を読み込んでください。</p>;
  const selected = available.find(g => g.id === choice) ?? available[0];
  return <>
    <small>話者欄からも追加できます。新しい表情は自動で追加されます。制作中の表情や既定値は保持されます。</small>
    <div className="input-row">
      <label>登録済みキャラ
        <select aria-label="登録済みキャラ" disabled={busy || !selected}
          value={selected?.id ?? ""} onChange={event => setChoice(event.target.value)}>
          {!selected && <option value="">追加できるキャラはありません</option>}
          {groups.map(g => <option key={g.id} value={g.id} disabled={!available.includes(g)}>
            {g.name}（{g.draft?.collection.items.length ?? 0}件）
            {characters.some(c => c.id === g.id) ? "追加済み" : !g.draft?.collection.defaultId ? "未設定" : ""}
          </option>)}
        </select>
      </label>
      <button type="button" className="secondary" disabled={busy || !selected}
        onClick={() => onAdd(snapshot, [selected.id])}>選択したキャラを追加</button>
      <button type="button" className="secondary" disabled={busy || !selected}
        onClick={() => onAdd(snapshot, available.map(g => g.id))}>全員を追加</button>
    </div>
    {groups.some(g => !g.draft?.collection.defaultId) &&
      <p className="hint">既定プリセットがないキャラは追加対象から外れます。</p>}
  </>;
}
