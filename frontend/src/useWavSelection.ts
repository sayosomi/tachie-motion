import { useEffect, useState, type MouseEvent } from "react";
import type { NextProjectFile } from "./multiProjectFile";

export function useWavSelection(project: NextProjectFile, focus: (id: string) => void) {
  const [group, setGroup] = useState<{ anchor: string; ids: Set<string> }>();
  const order = project.wavs.map(w => w.id);
  const active = project.selectedWavId;
  // Adding WAVs or focusing an unrelated speaker must not revive a previous batch.
  useEffect(() => {
    if (group && (!active || !group.ids.has(active))) setGroup(undefined);
  }, [active, group]);
  const ids = new Set(active && group?.ids.has(active)
    ? order.filter(id => group.ids.has(id)) : active ? [active] : []);
  const anchor = group && ids.has(group.anchor) ? group.anchor : active;

  function select(id: string, event?: MouseEvent) {
    const toggle = event?.metaKey || event?.ctrlKey;
    const next = toggle ? new Set(ids) : new Set<string>();
    let start = id;
    if (event?.shiftKey && anchor) {
      start = anchor;
      const a = order.indexOf(anchor), b = order.indexOf(id);
      order.slice(Math.min(a,b), Math.max(a,b) + 1).forEach(key => next.add(key));
    } else if (toggle && next.has(id) && next.size > 1) {
      next.delete(id);
      start = anchor && next.has(anchor) ? anchor : [...next][0];
    } else {
      next.add(id);
    }
    setGroup({ anchor: start, ids: next });
    focus(next.has(id) ? id : start);
  }
  return { ids, select };
}
