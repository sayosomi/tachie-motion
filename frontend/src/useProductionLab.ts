import { useEffect, useState } from "react";
import type { SharedProjectWav } from "./multiProjectFile";

type Lab = { status: "valid" | "missing" | "invalid" | "error"; reason?: string };

export function useProductionLab(row?: SharedProjectWav) {
  const path = row?.wavPath;
  const identity = row?.wav.source_identity;
  const [result, setResult] = useState<{ path: string; identity: string; lab: Lab }>();
  useEffect(() => {
    if (!path || !identity) return;
    const controller = new AbortController();
    setResult(undefined);
    const publish = (lab: Lab) => {
      if (!controller.signal.aborted) setResult({ path, identity, lab });
    };
    void inspectLab(path, identity, controller.signal).then(publish);
    return () => controller.abort();
  }, [path, identity]);
  return result && result.path === path && result.identity === identity ? result.lab : undefined;
}

export async function inspectLab(path: string, identity: string, signal: AbortSignal): Promise<Lab> {
  try {
    const response = await fetch("/api/wav-lab", {
      method: "POST", signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, source_identity: identity }),
    });
    if (response.ok) return await response.json();
  } catch { /* Network errors cannot establish LAB validity. */ }
  return { status: "error" };
}
