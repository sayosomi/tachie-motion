import type { NextProjectFile } from "./multiProjectFile";
import useWavPlayback from "./WavPlayback";
import useEditorWaveform from "./useEditorWaveform";
import WavWaveform from "./WavWaveform";
import { wavFilename } from "./utteranceItems";

export default function ProductionAudio({ item, disabled }: {
  item: NextProjectFile["wavs"][number]; disabled: boolean;
}) {
  const player = useWavPlayback([item]);
  const { peaks, unavailable } = useEditorWaveform(item, player);
  const playing = player.activeId && !player.paused;
  return <>
    {player.audioElement}
    <div className="audio-strip">
      <button disabled={disabled || player.loading} onClick={() => player.toggleItem(item.id)}>
        {playing ? "一時停止" : "再生"}
      </button>
      <WavWaveform name={wavFilename(item.wavPath)} peaks={peaks} disabled={disabled}
        duration={item.wav.duration_seconds} elapsed={player.elapsed}
        onSeek={time => player.activeId ? player.seek(time) : player.toggleItem(item.id, time)} />
      <small>{player.elapsed.toFixed(2)} / {item.wav.duration_seconds.toFixed(2)} 秒</small>
    </div>
    {unavailable && <p className="hint">波形を表示できません。</p>}
    {player.status && <p role="status">{player.status}</p>}
  </>;
}
