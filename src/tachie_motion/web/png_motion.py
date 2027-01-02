"""Full-image PNG cycles and phrase-paced speech on the video frame clock."""

from .png_folder import MAX_FILES

# A brief low-energy gap between syllables must not restart the cycle. Only
# bridge gaps bounded by speech, so leading/trailing silence remains still.
SPEECH_RMS = 0.0125
BRIDGE_MS = 200


def validate_png_motion(motion, layers, is_folder):
    if not is_folder:
        raise ValueError("PNGの切り替えにはPNGフォルダが必要です。")
    if (type(motion) is not dict or set(motion) != {"kind", "paths", "intervalMs"}
            or motion["kind"] not in ("loop", "talk")
            or type(motion["intervalMs"]) is not int
            or not 1 <= motion["intervalMs"] <= 60000):
        raise ValueError("PNGの動作と切り替え間隔を確認してください。")
    paths = motion["paths"]
    if (type(paths) is not list or not 2 <= len(paths) <= MAX_FILES
            or (motion["kind"] == "talk" and len(paths) != 2)
            or any(type(p) is not str or not p.isascii() or not p.isdigit()
                   or len(p) > 3 or str(int(p)) != p for p in paths)
            or len(set(paths)) != len(paths)):
        raise ValueError("切り替えるPNGの枚数や重複を確認してください。")
    if (type(layers) is not list or len(layers) > MAX_FILES
            or any(type(entry) is not dict or type(entry.get("path")) is not str
                   or type(entry.get("visible")) is not bool for entry in layers)):
        raise ValueError("PNGの表示設定が不正です。")
    base = {entry["path"]: entry["visible"] for entry in layers}
    if any(base.get(path) is not (i == 0) for i, path in enumerate(paths)):
        raise ValueError("PNGの先頭画像と固定表示が一致しません。")


def validate_png_preset(preset, is_folder):
    if "pngMotion" not in preset:
        return
    motion = preset["pngMotion"]
    validate_png_motion(motion, preset["base"], is_folder)
    if (preset["blinkEnabled"] is not False
            or preset.get("mouthMotionEnabled") is not (motion["kind"] == "talk")
            or any(key in preset for key in ("eyes", "openMouth", "aiueoMouth"))):
        raise ValueError("PNGの動作設定と口・目の設定が競合しています。")


def speech_frames(frames, fps):
    speaking = bytearray(len(frames))
    previous = None
    for i, frame in enumerate(frames):
        if frame.rms < SPEECH_RMS:
            continue
        if previous is not None and (i - previous - 1) * 1000 <= BRIDGE_MS * fps:
            for gap in range(previous + 1, i):
                speaking[gap] = 1
        speaking[i] = 1
        previous = i
    return speaking


def frame_choices(segments, segment_frames, fps, schedule):
    """Resolve whole-image indices without rounding the period to integer frames."""
    speaking = (speech_frames(schedule.frames, fps)
                if any(s.get("png_motion", {}).get("kind") == "talk" for s in segments)
                else None)
    start = previous = None
    for i, segment in enumerate(segment_frames):
        if segment != previous:
            start, previous = None, segment
        motion = segments[segment].get("png_motion")
        if not motion:
            yield 0
            continue
        talk = motion["kind"] == "talk"
        if talk and not speaking[i]:
            start = None
            yield 0
            continue
        if start is None:
            start = i
        # A cycle starts on the first loop image, or the second (voiced)
        # image immediately at speech onset. Show each for at least one frame.
        tick = (i - start) * 1000 // max(1000, fps * motion["intervalMs"])
        yield (tick + int(talk)) % len(motion["paths"])
