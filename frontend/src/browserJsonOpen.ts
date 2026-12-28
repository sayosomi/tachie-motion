// Chrome/Edge use the same per-origin directory history for open and save
// with matching picker IDs. File handles stay out of project data.
export const timelinePicker = "tachie-resolve-timeline";
export const projectPicker = "tachie-production-project";
export const libraryPicker = "tachie-character-library";

type OpenWindow = Window & {
  showOpenFilePicker?: (options: {
    id: string; multiple: false;
    types: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<{ getFile(): Promise<File> }[]>;
};

export function chooseJson(id: string, fallback: HTMLInputElement | null) {
  const browser = window as OpenWindow;
  if (!browser.showOpenFilePicker) {
    fallback?.click();
    return;
  }
  return browser.showOpenFilePicker({
    id, multiple: false,
    types: id === timelinePicker
      ? [{ description: "Resolve タイムライン", accept: { "application/octet-stream": [".otio", ".drt"] } }]
      : [{ description: id === projectPicker ? "制作JSON" : "全キャラ設定JSON",
      accept: { "application/json": [".json"] } }],
  }).then(([handle]) => handle.getFile()).catch((error: unknown) => {
    if (error instanceof DOMException && error.name === "AbortError") return null;
    throw error;
  });
}
