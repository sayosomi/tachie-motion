import { useEffect, useState } from "react";
import type { BlinkTiming } from "./blinkTiming";
import BlinkTimingEditor from "./BlinkTimingEditor";
import { updateCharacterDraftGroup, type CharacterDraftCatalog, type CharacterDraftGroup } from "./characterDraftCatalog";
import { matchesSource } from "./presetDraftStorage";
import { withDefaultBlinkTiming } from "./presetModel";

export type BlinkSave = {
  id: string;
  path: string;
  fingerprint: string;
  timing: BlinkTiming;
};

type Props = {
  disabled: boolean;
  onSaved: (change: BlinkSave) => void;
  groups: CharacterDraftGroup[];
  change: (apply: (current: CharacterDraftCatalog) => CharacterDraftCatalog) => boolean;
};

export default function CharacterBlinkSettings({ groups, change, disabled, onSaved }: Props) {
  if (!groups.length) return <p>「キャラクター」でキャラを追加してください。</p>;
  return <div className="blink-list">
    {groups.map(({ id, name, draft }) => {
      const timing = draft?.collection.blinkTiming;
      if (!draft) return <fieldset key={id}><legend>{name}</legend>
        <p className="hint">「キャラクター」で立ち絵PSDまたはPNGフォルダを読み込んでください。</p>
      </fieldset>;
      if (!timing) return <MissingTiming key={id} name={name} path={draft.path}
        initialize={(fingerprint, layers) => change(current => {
          const latest = current.groups.find(g => g.id === id)?.draft;
          if (!latest || latest.path !== draft.path || !matchesSource(latest, fingerprint, layers)) {
            throw new Error(name + " のPSDが保存時と一致しません。");
          }
          return updateCharacterDraftGroup(current, id, {
            ...latest, collection: withDefaultBlinkTiming(latest.collection),
          });
        })} />;
      return <BlinkTimingEditor key={id} name={name} timing={timing} disabled={disabled}
        onSave={next => {
          const saved = change(current => {
            const latest = current.groups.find(g => g.id === id)?.draft;
            if (!latest) throw new Error(name + " のPSDが未登録です。");
            return updateCharacterDraftGroup(current, id, {
              ...latest, collection: { ...latest.collection, blinkTiming: next },
            });
          });
          if (saved) onSaved({ id, path: draft.path, fingerprint: draft.fingerprint, timing: next });
          return saved;
        }} />;
    })}
  </div>;
}

// Only missing timings require PSD validation and persisted defaults.
function MissingTiming({ name, path, initialize }: {
  name: string; path: string;
  initialize: (fingerprint: string, layers: Parameters<typeof matchesSource>[2]) => boolean;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void fetch("/api/psd", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, include_preview: false }), signal,
    }).then(async response => {
      if (!response.ok) throw new Error();
      const { fingerprint, layers } = await response.json();
      if (!signal.aborted && !initialize(fingerprint, layers)) setFailed(true);
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [path]);
  return <fieldset><legend>{name}</legend>
    <p className="hint">{failed ? "初期値を保存できません。元のPSDを確認してください。" : "PSDを確認中…"}</p>
  </fieldset>;
}
