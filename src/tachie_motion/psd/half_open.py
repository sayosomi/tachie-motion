"""Temporarily compress selected mouth leaves in their original stacking order."""

from contextlib import contextmanager, ExitStack

from PIL import Image
from psd_tools import PSDImage

from .visibility import IndexPath, resolve_layer


def _visible_pixels(psd, layer):
    left, top, right, bottom = layer.bbox
    left, top = max(0, left), max(0, top)
    right, bottom = min(psd.width, right), min(psd.height, bottom)
    if left >= right or top >= bottom:
        return None

    # Isolate this leaf including its own mask and opacity. Clipping and the
    # document ICC profile are applied once, during the final PSD composite.
    clipped = layer.clipping
    try:
        if clipped:
            layer.clipping = False
        image = layer.composite(viewport=(left, top, right, bottom), force=True,
                                apply_icc=False, layer_filter=lambda item: item is layer)
    finally:
        if clipped:
            layer.clipping = True
    if image is None:
        return None
    rgba = image.convert("RGBA")
    box = rgba.getchannel("A").getbbox()
    if box is None:
        return None
    return left + box[0], top + box[1], rgba.crop(box)


@contextmanager
def half_open_layers(psd: PSDImage, paths: tuple[IndexPath, ...]):
    """Use one vertical pivot for all mouth parts, excluding transparent margins."""
    parts = []
    for path in paths:
        layer = resolve_layer(psd, path)
        pixels = _visible_pixels(psd, layer)
        if pixels:
            parts.append((layer, path[-1], *pixels))
    if not parts:
        yield
        return

    top = min(y for _, _, _, y, _ in parts)
    height = max(y + image.height for _, _, _, y, image in parts) - top
    target = (height + 1) // 2
    with ExitStack() as restore:
        for layer, index, x, y, image in parts:
            # Resize alpha together with color. Align separate drawings (e.g.
            # teeth and tongue) to the same rows even on odd-sized mouths.
            strip = Image.new("RGBA", (image.width, height))
            strip.paste(image, (0, y - top))
            scaled = strip.resize((image.width, target), Image.Resampling.BOX)
            parent = layer.parent
            replacement = parent.create_pixel_layer(
                scaled, left=x, top=top + (height - target) // 2,
            )
            parent.remove(replacement)
            replacement.blend_mode = layer.blend_mode
            replacement.clipping = layer.clipping
            parent[index] = replacement
            restore.callback(parent.__setitem__, index, layer)
        yield
