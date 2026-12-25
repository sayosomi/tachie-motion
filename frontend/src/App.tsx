import { useRef, useState } from "react";
import CharacterPresetWorkspace, { type CharacterEditorHandle } from "./CharacterPresetWorkspace";
import ProductionWorkspace from "./ProductionWorkspace";
export default function App() {
  const editor = useRef<CharacterEditorHandle>(null);
  const [screen, setScreen] = useState<"presets" | "production">("presets");
  const [productionVisited, setProductionVisited] = useState(false);
  const [projectBusy, setProjectBusy] = useState(false);
  const [restoringFirst, setRestoringFirst] = useState(false);
  const [savingLibrary, setSavingLibrary] = useState(false);
  return <>
    <nav className="app-mode-tabs" aria-label="画面切り替え">
      <div className="brand"><span className="brand-mark">t</span>tachie-motion</div>
      <button type="button" disabled={projectBusy || savingLibrary} aria-pressed={screen === "presets"}
        onClick={() => setScreen("presets")}>キャラクター</button>
      <button type="button" disabled={projectBusy || savingLibrary || restoringFirst} aria-pressed={screen === "production"}
        onClick={() => {
          if (editor.current && !editor.current.confirmLeave()) return;
          setProductionVisited(true);
          setScreen("production");
        }}>
        制作
      </button>
    </nav>
    {screen === "presets" && <CharacterPresetWorkspace ref={editor} onRestoring={setRestoringFirst} onSaving={setSavingLibrary} />}
    {productionVisited && <div hidden={screen !== "production"}>
      <ProductionWorkspace active={screen === "production"} onProjectBusyChange={setProjectBusy} />
    </div>}
  </>;
}
