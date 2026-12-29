"""Render on the original PSD canvas, then crop using fixed all-layer bounds.

The source PSD stays untouched on disk. Every render from one unchanged PSD
uses the same origin and dimensions, regardless of active visibility.
"""

from dataclasses import dataclass
from io import BytesIO
from pathlib import Path

from psd_tools import PSDImage

from tachie_motion.psd.bounds import Box, FixedBounds, compute_fixed_bounds, leaf_bboxes
from tachie_motion.psd.half_open import half_open_layers
from tachie_motion.psd.pose_cache import active_pose
from tachie_motion.psd.raster import composite_rgba
from tachie_motion.psd.visibility import IndexPath


@dataclass(frozen=True, slots=True)
class CropReport:
    bounds: FixedBounds
    alpha_box: Box | None


def write_fixed_crop_png(
    psd: PSDImage,
    output: Path,
    *,
    padding: int = 16,
    half_open: tuple[IndexPath, ...] = (),
) -> CropReport:
    """Write a fixed-size PNG; reject crops that discard nontransparent pixels.

    Layer bbox unions are a candidate crop. Effects and masks can extend past
    the union, so verify the alpha extent in the freshly rendered full canvas.
    This only checks the current visible state; other states must be sampled.
    """
    pose = active_pose(psd, padding, half_open)
    if pose:
        cache, key = pose
        entry = cache.get(key)
        if entry is not None:
            png, report = entry
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(png)
            return report
    bounds = compute_fixed_bounds(
        leaf_bboxes(psd),
        canvas_width=psd.width,
        canvas_height=psd.height,
        padding=padding,
    )
    # Bounds and cache identity must use the unmodified source tree.
    with half_open_layers(psd, half_open):
        full = composite_rgba(psd)
    alpha_box = full.getchannel("A").getbbox()

    if alpha_box is not None:
        x0, y0, x1, y1 = alpha_box
        if (
            x0 < bounds.left
            or y0 < bounds.top
            or x1 > bounds.right
            or y1 > bounds.bottom
        ):
            raise RuntimeError(
                "Rendered pixels extend beyond fixed crop: "
                f"alpha_bbox={alpha_box}, crop_box={bounds.box}. "
                "Increase --padding or revise the crop calculation."
            )

    output.parent.mkdir(parents=True, exist_ok=True)
    image = full.crop(bounds.box)
    report = CropReport(bounds=bounds, alpha_box=alpha_box)
    if pose and bounds.width * bounds.height * 4 <= cache.max_bytes:
        with BytesIO() as buffer:
            image.save(buffer, format="PNG")
            png = buffer.getvalue()
        output.write_bytes(png)
        cache.insert(key, png, report)
    else:
        image.save(output)
    return report


def scale_crop(path: Path, divisor: int) -> None:
    """Apply identical rounding to rendered poses and stills before encoding."""
    if divisor == 1:
        return
    from PIL import Image
    with Image.open(path) as image:
        size = tuple(max(1, (n + divisor - 1) // divisor) for n in image.size)
        scaled = image.resize(size, Image.Resampling.LANCZOS)
    # ProRes needs even dimensions. Pad the outer edge without stretching the pose.
    even = tuple(n + n % 2 for n in size)
    if size != even:
        padded = Image.new("RGBA", even)
        padded.paste(scaled, (0, 0))
        scaled = padded
    scaled.save(path)
