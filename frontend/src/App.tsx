import { useEffect, useRef, useState } from "react";
import CharacterPresetWorkspace, { type CharacterEditorHandle } from "./CharacterPresetWorkspace";
import ProductionWorkspace from "./ProductionWorkspace";
export default function App() {
  const editor = useRef<CharacterEditorHandle>(null);
  const [screen, setScreen] = useState<"presets" | "production" | "settings">("presets");
  const [timingOpen, setTimingOpen] = useState(false);
  const [productionVisited, setProductionVisited] = useState(false);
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
  return <>
    <nav className="app-mode-tabs" aria-label="画面切り替え">
      <div className="brand"><span className="brand-mark">t</span>tachie-motion</div>
      <button type="button" disabled={projectBusy || savingLibrary} aria-pressed={screen === "presets"}
        onClick={() => setScreen("presets")}>キャラクター</button>
      {(["production", "settings"] as const).map(tab =>
        <button key={tab} type="button" disabled={projectBusy || savingLibrary || restoringFirst || (tab === "settings" && libraryBusy)}
          aria-pressed={screen === tab} onClick={() => {
            if (screen === tab || (editor.current && !editor.current.confirmLeave(tab === "production"))) return;
            setTimingOpen(screen === "presets" && tab === "settings");
            setProductionVisited(true);
            setScreen(tab);
          }}>{tab === "production" ? "セリフ" : "設定"}</button>)}
    </nav>
    {productionVisited && <div hidden={screen === "presets"}>
      <ProductionWorkspace active={screen !== "presets"} settings={screen === "settings"}
        openSettings={() => { setTimingOpen(false); setScreen("settings"); }} onProjectBusyChange={setProjectBusy} />
    </div>}
    {screen === "settings" && !timingOpen && <section className="app timing-settings">
      <h2>キャラクター共通の瞬き</h2>
      <button type="button" className="secondary" disabled={projectBusy}
        onClick={() => setTimingOpen(true)}>選択中のキャラの瞬き時間を編集</button>
    </section>}
    {(screen === "presets" || (screen === "settings" && timingOpen)) && <CharacterPresetWorkspace ref={editor}
      settings={screen === "settings"} onFileBusy={setLibraryBusy} onRestoring={setRestoringFirst} onSaving={setSavingLibrary} />}
  </>;
}
