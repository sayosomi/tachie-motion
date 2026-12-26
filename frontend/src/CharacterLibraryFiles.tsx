import { chooseJson, libraryPicker } from "./browserJsonOpen";
import ActionMenu from "./ActionMenu";
import { useRef, useState } from "react";
import { saveJsonFile } from "./browserJsonSave";
import { readLibrary, serializeLibrary } from "./characterLibrary";
import type { CharacterDraftCatalog } from "./characterDraftCatalog";

type Props = {
  disabled: boolean;
  canSave: boolean;
  begin: (saving: boolean) => boolean;
  finish: (saving: boolean) => void;
  snapshot: () => CharacterDraftCatalog;
  onSaved: (catalog: CharacterDraftCatalog) => void;
  restore: (catalog: CharacterDraftCatalog) => boolean;
};

export default function CharacterLibraryFiles(props: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [action, setAction] = useState<"save" | "load" | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function run(file?: File | Promise<File | null>) {
    if (props.disabled || !props.begin(!file)) return;
    setAction(file ? "load" : "save");
    setMessage("");
    setError("");
    try {
      if (file) {
        const selected = await file;
        if (!selected) return;
        if (props.restore(await readLibrary(selected))) setMessage("全キャラ設定を読み込みました。");
      } else {
        const catalog = props.snapshot();
        const result = await saveJsonFile(serializeLibrary(catalog), libraryPicker,
          "tachie-characters.json", "全キャラ設定JSON");
        if (result.status === "saved") {
          try { props.onSaved(catalog); }
          catch (failure) {
            setError("JSONは保存しましたが、キャラを登録できませんでした。" +
              (failure instanceof Error ? failure.message : String(failure)));
            return;
          }
        }
        setMessage(result.status === "cancelled" ? "保存をキャンセルしました。" :
          `${catalog.groups.length}人分のJSONを保存しました：${result.filename}`);
      }
    } catch (failure) {
      setError((file ? "読込失敗：" : "JSONを保存できませんでした：") +
        (failure instanceof Error ? failure.message : String(failure)));
    } finally {
      props.finish(!file);
      setAction(null);
    }
  }

  return <section className="panel character-profile-actions" aria-label="全キャラ設定">
    <div className="panel-heading">
      <span role="note" className="autosave">● このブラウザに自動保存</span>
      {action && <span role="status">{action === "save" ? "保存中…" : "照合中…"}</span>}
      <ActionMenu label="ファイル" title="ファイル ⌄">
        <button type="button" className="secondary" disabled={props.disabled || !!action || !props.canSave}
          onClick={() => void run()}>{action === "save" ? "保存中…" : "全キャラを保存"}</button>
        <button type="button" className="secondary" disabled={props.disabled || !!action}
          onClick={() => { const choice = chooseJson(libraryPicker, input.current); if (choice) void run(choice); }}>{action === "load" ? "照合中…" : "全キャラを読み込む"}</button>
      </ActionMenu>
      <input ref={input} id="character-profile-file" type="file" hidden
          accept=".json,application/json" disabled={props.disabled || !!action}
          aria-label="全キャラ設定JSONファイル" onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void run(file);
          }} />
    </div>
    {message && <p role="status" className="hint profile-status">{message}</p>}
    {error && <p role="alert" className="hint warning">{error}</p>}
  </section>;
}
