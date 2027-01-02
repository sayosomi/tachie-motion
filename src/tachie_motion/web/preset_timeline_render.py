"""Compose multiple preset snapshots on a single fixed-crop WAV frame schedule.

Each state is rendered from a validated full PSD visibility map, not inherited
from its predecessor. Audio, ProRes verification and publication are handled by
the existing one-utterance writer.
"""

import json
from pathlib import Path
from collections.abc import Callable

from tachie_motion.animation.blink import schedule_random_blink_frames
from tachie_motion.lipsync.open_mouth import CLOSED, HALF_OPEN, OPEN, open_mouth_indices
from tachie_motion.psd.crop import write_fixed_crop_png
from tachie_motion.psd.tree import walk_layers
from tachie_motion.psd.visibility import parse_index_path, resolve_layer
from tachie_motion.presets import LayerState, LayerStateSet
from tachie_motion.web.aiueo_renderer import (
    AIUEO_KEYS, validate_aiueo_mouth, validate_psdtool_state,
)
from tachie_motion.web.eye_renderer import validate_closed_eye
from tachie_motion.web.preset_timeline import segments_by_frame
from .png_folder import PngStack
from .png_motion import frame_choices, validate_png_motion


def _validated_base(psd, layers: list[dict]) -> dict:
    """Apply a complete checked snapshot, resetting all visibility before poses."""
    if type(layers) is not list or not 0 < len(layers) <= 50_000:
        raise ValueError("Invalid timeline preset layers")
    states = []
    for entry in layers:
        if (type(entry) is not dict or set(entry) != {"path", "visible"}
                or type(entry["path"]) is not str or type(entry["visible"]) is not bool):
            raise ValueError("Malformed timeline preset visibility")
        states.append(LayerState(parse_index_path(entry["path"]), entry["visible"]))
    mapping = LayerStateSet(tuple(states))
    expected = {summary.index_path for summary in walk_layers(psd)}
    if len(mapping.layers) != len(expected) or {layer.path for layer in mapping.layers} != expected:
        raise ValueError("Timeline preset does not cover PSD snapshot")
    for entry in mapping.layers:
        resolve_layer(psd, entry.path).visible = entry.visible
    return {entry.path: entry.visible for entry in mapping.layers}


def _plan_poses(segments, segment_frames, blink_frames, lab_indices, schedule, fps, smooth_open):
    """Assign a PNG index to each *used* combination of preset, mouth and eye."""
    unique = {}
    requests = []
    for config in segments:
        signature = json.dumps({key: config.get(key) for key in (
            "layers", "mouth", "aiueo_mouth", "mode", "blink_enabled",
            "eyes", "blink_timing", "png_motion")}, sort_keys=True, allow_nan=False)
        if signature not in unique:
            if len(unique) >= 64:
                raise ValueError("Too many distinct preset pose configurations")
            unique[signature] = (config, {})
        requests.append(unique[signature][1])

    opened = ()
    if any(config["mode"] == "open" for config in segments):
        gate = (frame.mouth == "open" for frame in schedule.frames)
        opened = (open_mouth_indices(gate, fps) if smooth_open else
                  tuple(OPEN if active else CLOSED for active in gate))

    png_choices = (frame_choices(segments, segment_frames, fps, schedule)
                   if any("png_motion" in config for config in segments) else None)
    indices = []
    count = 0
    for frame, segment in enumerate(segment_frames):
        config = segments[segment]
        if png_choices is not None:
            variant = next(png_choices)
        elif config["mode"] == "aiueo":
            if lab_indices is None:
                raise ValueError("Timeline aiueo requires verified LAB")
            variant = lab_indices[frame]
        elif config["mode"] == "open":
            variant = opened[frame]
        else:
            variant = CLOSED
        key = (variant, config["blink_enabled"] and blink_frames[frame])
        poses = requests[segment]
        if key not in poses:
            poses[key] = count
            count += 1
        indices.append(poses[key])
    return unique.values(), tuple(indices), count


def render_timeline_states(
    psd, first: dict, changes: tuple[dict, ...], *,
    schedule, fps: int, mouth_groups: list[str] | None,
    eye_groups: list[str] | None, lab_indices: tuple[int, ...] | None,
    directory: Path, check_cancel: Callable[[], None],
    validate_open_mouth: Callable | None, smooth_open: bool = True,
    wait_frames: int | None = None,
) -> tuple[list[Path], tuple[int, ...]]:
    """Render all unique preset states and schedule frame indices across changes."""
    segments = [first, *changes]
    if wait_frames is not None and (changes or first.get("png_motion", {}).get("kind") != "loop"):
        raise ValueError("PNG wait requires one loop preset")
    if any("png_motion" in config for config in segments):
        for config in segments:
            if (config["blink_enabled"] or config["mode"] != "none"
                    or config["mouth"] or config["eyes"] or config["aiueo_mouth"]):
                raise ValueError("PNGの切り替えとPSDの動作を併用できません。")
            if "png_motion" in config:
                validate_png_motion(config["png_motion"], config["layers"], isinstance(psd, PngStack))
    required_blink_keys = {
        "interval_frames", "closed_frames", "jitter_frames",
        "phase_frames", "seed",
    }
    common_blink = None
    for config in segments:
        if config["blink_enabled"]:
            timing = config["blink_timing"]
            if (type(timing) is not dict or set(timing) != required_blink_keys
                    or any(type(v) is not int for v in timing.values())):
                raise ValueError("Blink requires explicit frame timing and seed")
            if common_blink is None:
                common_blink = timing
            elif timing != common_blink:
                raise ValueError("Blink timing must be character-wide for one WAV")
    frame_count = wait_frames if wait_frames is not None else len(schedule.frames)
    blink_frames = (schedule_random_blink_frames(
        frame_count=frame_count, **common_blink)
        if common_blink is not None else (False,) * frame_count)
    segment_frames = (0,) * frame_count if wait_frames is not None else segments_by_frame(
        changes, samples=schedule.sample_count,
        sample_rate=schedule.sample_rate, fps=fps,
        frame_count=frame_count,
    )
    plans, indices, count = _plan_poses(
        segments, segment_frames, blink_frames, lab_indices, schedule, fps, smooth_open)
    # Restore draws fresh blinks. If the first blink can fall within this WAV,
    # budget both eye states for each used mouth, independently of today's draw.
    budget_count = count
    if (common_blink and common_blink["jitter_frames"] and
            common_blink["phase_frames"] - common_blink["jitter_frames"] < len(indices)):
        budget_count = sum(
            2 * len({mouth for mouth, _ in poses}) if config["blink_enabled"] else len(poses)
            for config, poses in plans)
    # Old signed single-preset exports used the separate two-pose renderer
    # without the timeline cap. Preserve that path's limits for exact restores.
    if (changes or smooth_open) and budget_count * psd.width * psd.height * 4 > 512 * 1024 * 1024:
        raise ValueError("Timeline pose images exceed the 512 MiB RGBA safety budget")
    pngs = [directory / f"pose-{i}.png" for i in range(count)]
    # Validate even presets that are too short to intersect a frame center.
    for config, poses in plans:
        check_cancel()
        base = _validated_base(psd, config["layers"])
        mode = config["mode"]
        if mode not in ("none", "open", "aiueo"):
            raise ValueError("Invalid timeline lip mode")
        closed_eye = (validate_closed_eye(
            psd, base, config["eyes"], eye_groups, mouth_groups)
            if config["blink_enabled"] else None)
        if closed_eye is not None and mode != "none" and not mouth_groups:
            raise ValueError("Blink with lip motion requires mouth PSD groups")
        shapes = (validate_open_mouth(psd, base, config["mouth"], mouth_groups)
                  if mode == "open" else None)
        six = (validate_aiueo_mouth(psd, base, config["aiueo_mouth"], mouth_groups)
               if mode == "aiueo" else None)
        if six is not None and lab_indices is None:
            raise ValueError("Timeline aiueo requires verified LAB")
        summaries = tuple(walk_layers(psd))
        if not poses:
            validate_psdtool_state(summaries, base, "timeline pose")
        for (variant, blinking), index in poses.items():
            check_cancel()
            pose = dict(closed_eye if blinking else base)
            half_open = ()
            if motion := config.get("png_motion"):
                for i, path in enumerate(motion["paths"]):
                    pose[(int(path),)] = i == variant
            elif six is not None:
                pose.update(six[AIUEO_KEYS[variant]])
            elif shapes and variant != CLOSED:
                opened = shapes["opened"]
                pose.update(opened)
                if variant == HALF_OPEN and any(base[p] != v for p, v in opened.items()):
                    half_open = tuple(p for p, visible in opened.items() if visible)
            validate_psdtool_state(summaries, pose, "timeline pose")
            for layer, visible in pose.items():
                resolve_layer(psd, layer).visible = visible
            write_fixed_crop_png(psd, pngs[index], padding=16, half_open=half_open)
    return pngs, indices
