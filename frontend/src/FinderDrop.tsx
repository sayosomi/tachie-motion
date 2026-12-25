import { flushSync } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export function dropMetadata(files: File[], kind: string) {
  if (kind === "psd" && files.length !== 1) throw new Error("PSDは1キャラにつき1ファイルずつ追加してください。");
  if (!files.length || files.length > 256) throw new Error("WAVは一度に1〜256件まで追加できます。");
  if (files.some(file => !file.name.toLowerCase().endsWith("." + kind))) {
    throw new Error(kind.toUpperCase() + "ファイルだけをドロップしてください。");
  }
  return files.map(file => ({ name: file.name, size: file.size, modified: file.lastModified }));
}

type Props = {
  kind: "wav" | "psd";
  disabled: boolean;
  available: boolean;
  onFiles: (files: File[]) => void;
};

/** Only the active editor receives file drops. Internal preset drags keep their own handlers. */
export default function FinderDrop({ kind, disabled, available, onFiles }: Props) {
  const target = useRef<HTMLSpanElement>(null);
  const latest = useRef(onFiles);
  useLayoutEffect(() => { latest.current = onFiles; }, [onFiles]);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const active = () => target.current && !target.current.closest("[hidden]");
    const over = (e: DragEvent) => {
      if (!active() || !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = disabled ? "none" : "copy";
      setDragging(!disabled);
    };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDragging(false); };
    const drop = (e: DragEvent) => {
      setDragging(false);
      if (!active() || !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      if (disabled) return;
      const files = Array.from(e.dataTransfer.files);
      // Dropping, unlike clicking the Finder button, need not move focus.
      // Commit blur-driven fields before the picker locks the project.
      const field = document.activeElement;
      if (field instanceof HTMLInputElement) flushSync(() => field.blur());
      if (active()) latest.current(files);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [disabled]);
  const label = kind === "wav" ? "WAVをドロップ（複数可）" : "PSDをドロップ";
  return <span ref={target} className={dragging ? "drop-overlay" : "drop-hint"}>
    {available ? label : dragging ? "Mac専用ランチャーで起動してください" : null}
  </span>;
}
