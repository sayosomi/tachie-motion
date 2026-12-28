import { useEffect, useState } from "react";
import { decodeWavPeaks, MAX_WAVEFORM_BYTES } from "./wavPeaks";
import type { SharedProjectWav } from "./multiProjectFile";
import type { WavPlaybackControls } from "./WavPlayback";

type Result = { key: string; peaks: number[] | null; unavailable: boolean; failure?: string };

/** Decode the selected WAV without requiring playback. Never fetch all WAV rows. */
export default function useEditorWaveform(
  item: Pick<SharedProjectWav, "id" | "wavPath" | "wav" | "sourceRange">, playback: WavPlaybackControls,
): { peaks: number[] | null; unavailable: boolean; failure?: string } {
  const range = item.sourceRange;
  const key = JSON.stringify([item.id, item.wavPath, item.wav.source_identity, range]);
  const samples = range ? Math.ceil(range.duration * item.wav.sample_rate / range.rate) : item.wav.samples;
  const [result, setResult] = useState<Result | null>(null);
  const playingThisWav = playback.activeId === item.id;
  const cached = result?.key === key ? result : null;

  useEffect(() => {
    // A running audio player already downloads and analyzes the same WAV.
    if (playingThisWav || cached) return;
    const controller = new AbortController();
    void (async () => {
      let peaks: number[] | null = null;
      let failure: string | undefined;
      try {
        // No need to download a WAV that cannot fit the existing decoder cap
        // even at the smallest possible uncompressed bytes per PCM sample.
        if (samples <= MAX_WAVEFORM_BYTES) {
          const response = await fetch("/api/wav-playback", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: item.wavPath, source_identity: item.wav.source_identity,
              source_range: item.sourceRange }),
            signal: controller.signal,
          });
          if (!response.ok) {
            const error = await response.json();
            if (typeof error.detail === "string") failure = error.detail;
          } else {
            const blob = await response.blob();
            if (!controller.signal.aborted) {
              peaks = await decodeWavPeaks(blob, controller.signal);
            }
          }
        }
      } catch {
        // A decoding/transport error is not an editing or source-write error.
      }
      if (!controller.signal.aborted) {
        setResult({ key, peaks, unavailable: !peaks, failure });
      }
    })();
    return () => controller.abort();
  }, [key, playingThisWav, cached, samples, item.wavPath]);

  const playbackPeaks = playingThisWav && playback.waveform?.sourceId === item.id
    ? playback.waveform.peaks : null;
  return {
    peaks: playbackPeaks ?? cached?.peaks ?? null,
    failure: cached?.failure,
    unavailable: !playingThisWav && !!cached?.unavailable,
  };
}
