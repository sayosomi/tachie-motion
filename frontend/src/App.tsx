import { useEffect, useRef, useState } from "react";
import CharacterPresetWorkspace, { type CharacterEditorHandle } from "./CharacterPresetWorkspace";
import type { BlinkSave } from "./CharacterBlinkSettings";
import ProductionWorkspace from "./ProductionWorkspace";
export default function App() {
  const editor = useRef<CharacterEditorHandle>(null);
  const fromResolve = location.hash.startsWith("#resolve=");
  const [screen, setScreen] = useState<"presets" | "production" | "settings">(fromResolve ? "production" : "presets");
  const [productionVisited, setProductionVisited] = useState(fromResolve);
  const [blinkSave, setBlinkSave] = useState<BlinkSave>();
  const [projectBusy, setProjectBusy] = useState(false);
  const [restoringFirst, setRestoringFirst] = useState(false);
  const [libraryBusy, setLibraryBusy] = useState(false);
  const [savingLibrary, setSavingLibrary] = useState(false);
  useEffect(() => {
    if (screen !== "settings") return;
    // The settings tab has no drop target. Never navigate away with unsaved edits.
    function preventFileNavigation(event: DragEvent) {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    }
    window.addEventListener("dragover", preventFileNavigation);
    window.addEventListener("drop", preventFileNavigation);
    return () => {
      window.removeEventListener("dragover", preventFileNavigation);
      window.removeEventListener("drop", preventFileNavigation);
    };
  }, [screen]);
  function canLeaveSettings() {
    return screen !== "settings" || !document.querySelector('[data-unsaved-blink="true"]') ||
      window.confirm("未保存の瞬き時間を破棄して移動しますか？");
  }
  return <>
    <nav className="app-mode-tabs" aria-label="画面切り替え">
      <div className="brand"><span className="brand-mark">t</span>tachie-motion</div>
      <button type="button" disabled={projectBusy || savingLibrary} aria-pressed={screen === "presets"}
        onClick={() => { if (canLeaveSettings()) setScreen("presets"); }}>キャラクター</button>
      {(["production", "settings"] as const).map(tab =>
        <button key={tab} type="button" disabled={projectBusy || savingLibrary || restoringFirst || (tab === "settings" && libraryBusy)}
          aria-pressed={screen === tab} onClick={() => {
            if (screen === tab || !canLeaveSettings() || (editor.current && !editor.current.confirmLeave(tab === "production"))) return;
            setProductionVisited(true);
            setScreen(tab);
          }}>{tab === "production" ? "セリフ" : "設定"}</button>)}
    </nav>
    {productionVisited && <div hidden={screen === "presets"}>
      <ProductionWorkspace blinkSave={blinkSave} active={screen !== "presets"} settings={screen === "settings"}
        openSettings={() => setScreen("settings")} onProjectBusyChange={setProjectBusy} />
    </div>}
    {screen !== "production" && <CharacterPresetWorkspace ref={editor} projectBusy={projectBusy} onBlinkSaved={setBlinkSave}
      settings={screen === "settings"} onFileBusy={setLibraryBusy} onRestoring={setRestoringFirst} onSaving={setSavingLibrary} />}
  </>;
}
