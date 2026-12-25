import { useRef, useState } from "react";
import CharacterPresetWorkspace, { type CharacterEditorHandle } from "./CharacterPresetWorkspace";
import UtteranceWorkspace from "./UtteranceWorkspace";
import ProductionWorkspace from "./ProductionWorkspace";
import type { UtteranceItem } from "./utteranceItems";

export default function App() {
  const editor = useRef<CharacterEditorHandle>(null);
  const [screen, setScreen] = useState<"presets" | "speech" | "production">("presets");
  const [speechVisited, setSpeechVisited] = useState(false);
  const [productionVisited, setProductionVisited] = useState(false);
  const [projectBusy, setProjectBusy] = useState(false);
  const [savingLibrary, setSavingLibrary] = useState(false);
  // Keep the WAV references alive while the preset screen is mounted so a
  // preset cannot be deleted out from under an existing utterance or point.
  const [utterances, setUtterances] = useState<UtteranceItem[]>([]);
  // WAV inspection may finish after switching screens. Keep this guard
  // synchronous, independent of React's render/commit scheduling.
  const pendingWavRegistrations = useRef(0);
  const changePendingWavRegistrations = (delta: number) => {
    pendingWavRegistrations.current += delta;
  };

  return <>
    <nav className="app-mode-tabs" aria-label="画面切り替え">
      <button type="button" disabled={projectBusy || savingLibrary} aria-pressed={screen === "presets"}
        onClick={() => setScreen("presets")}>プリセット</button>
      <button type="button" disabled={projectBusy || savingLibrary} aria-pressed={screen === "speech"}
        onClick={() => {
          if (editor.current && !editor.current.confirmLeave()) return;
          setSpeechVisited(true);
          setScreen("speech");
        }}>セリフ</button>
      <button type="button" disabled={projectBusy || savingLibrary} aria-pressed={screen === "production"}
        onClick={() => {
          if (editor.current && !editor.current.confirmLeave()) return;
          setProductionVisited(true);
          setScreen("production");
        }}>
        制作（試作）
      </button>
    </nav>
    {screen === "presets" && <CharacterPresetWorkspace ref={editor} onSaving={setSavingLibrary} utterances={utterances}
      isWavRegistrationPending={() => pendingWavRegistrations.current > 0} />}
    {speechVisited && <div hidden={screen !== "speech"}>
      <UtteranceWorkspace active={screen === "speech"}
        items={utterances} setItems={setUtterances}
        onWavRegistrationPendingChange={changePendingWavRegistrations}
        onProjectBusyChange={setProjectBusy} />
    </div>}
    {productionVisited && <div hidden={screen !== "production"}>
      <ProductionWorkspace active={screen === "production"} onProjectBusyChange={setProjectBusy} />
    </div>}
  </>;
}
