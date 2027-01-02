"""Silent ProRes holds with the selected preset's independent eye schedule."""
from pathlib import Path
from tempfile import TemporaryDirectory

from tachie_motion.animation.blink import schedule_random_blink_frames
from tachie_motion.psd.crop import scale_crop, write_fixed_crop_png
from tachie_motion.psd.tree import walk_layers
from tachie_motion.render.sequence import encode_prores_sequence
from .aiueo_renderer import validate_psdtool_state
from .eye_renderer import render_blink_states, validate_closed_eye
from .preset_utterance import validated_snapshot
from .preset_timeline_render import render_timeline_states


def render_wait(path, psd_path, fingerprint, pose, groups, frames, fps, divisor, progress=None):
    psd, base = validated_snapshot(psd_path, fingerprint, pose["layers"])
    validate_psdtool_state(tuple(walk_layers(psd)), base, "待機")
    with TemporaryDirectory(dir=path.parent) as tmp:
        folder = Path(tmp)
        if "png_motion" in pose:
            images, indices = render_timeline_states(
                psd, pose, (), schedule=None, wait_frames=frames, fps=fps,
                mouth_groups=None, eye_groups=None, lab_indices=None,
                directory=folder, validate_open_mouth=None,
                check_cancel=lambda: progress.check(progress.token) if progress else None)
        elif pose["blink_enabled"]:
            closed = validate_closed_eye(psd, base, pose["eyes"], groups.get("eyes"), groups.get("mouth"))
            images = render_blink_states(psd, base, closed, ({},), folder)
            indices = tuple(map(int, schedule_random_blink_frames(
                frame_count=frames, **pose["blink_timing"])))
        else:
            images = [folder / "base.png"]
            write_fixed_crop_png(psd, images[0])
            indices = (0,) * frames
        for image in images:
            scale_crop(image, divisor)
        encode_prores_sequence(images, indices, path, fps=fps,
                               on_frame=progress.frame if progress else None)
