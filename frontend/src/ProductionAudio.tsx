import type { NextProjectFile } from "./multiProjectFile";
import useWavPlayback from "./WavPlayback";
import useEditorWaveform from "./useEditorWaveform";
import WavWaveform from "./WavWaveform";
import { wavFilename } from "./utteranceItems";
import { formatClipVolume } from "./timelinePlacement";

export default function ProductionAudio({ item, disabled }: {
  item: NextProjectFile["wavs"][number]; disabled: boolean;
}) {
  const player = useWavPlayback([item]);
  const { peaks, unavailable, failure } = useEditorWaveform(item, player);
  const range = item.sourceRange;
  const duration = range ? Math.min(range.duration / range.rate,
    item.wav.duration_seconds - range.start / range.rate) : item.wav.duration_seconds;
  const playing = player.activeId && !player.paused;
  return <>
    {player.audioElement}
    {!!item.clipVolumeDb && <p className="hint">クリップ音量 {formatClipVolume(item.clipVolumeDb)}　試聴・波形・MOV内の音声は元の音量です。</p>}
    {range && <p className="hint">元WAVの使用範囲　{range.start} ～ {range.start + range.duration} フレーム（{range.rate} fps・終了位置を含まず）</p>}
    <div className="audio-strip">
      <button disabled={disabled} onClick={() => player.toggleItem(item.id)}>
        {player.loading ? "取消" : playing ? "一時停止" : "再生"}
      </button>
      <WavWaveform name={wavFilename(item.wavPath)} peaks={player.status ? null : peaks} disabled={disabled}
        duration={duration} elapsed={player.elapsed}
        onSeek={time => player.activeId ? player.seek(time) : player.toggleItem(item.id, time)} />
      <small>{player.elapsed.toFixed(2)} / {duration.toFixed(2)} 秒</small>
    </div>
    {unavailable && !player.status && <p className="hint">{failure ?? "波形を表示できません。"}</p>}
    {player.status && <p role="status">{player.status}</p>}
  </>;
}
