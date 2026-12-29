"""Temporarily compress selected mouth leaves in their original stacking order."""

from contextlib import contextmanager, ExitStack

from PIL import Image, ImageChops
from psd_tools import PSDImage
from psd_tools.composite import composite_pil
from psd_tools.constants import BlendMode

from .visibility import IndexPath, resolve_layer


def _batches(psd, paths):
    """Keep fixed siblings and layers that blend with the backdrop in place."""
    selected = {resolve_layer(psd, path): path[-1] for path in sorted(paths)}
    merged = set()
    batch = []
    for layer, index in selected.items():
        if layer in merged:
            continue
        clips = [clip for clip in layer.clip_layers if clip.is_visible()]
        independent = (not layer.clipping and layer.blend_mode == BlendMode.NORMAL
                       and all(clip in selected for clip in clips))
        # A hidden alternative mouth between two parts adds no visible edge.
        if batch and (not independent or layer.parent is not batch[-1].parent
                      or any(layer.parent[i].is_visible()
                             for i in range(selected[batch[-1]] + 1, index))):
            yield selected[batch[0]], batch
            batch = []
        if independent:
            batch.extend([layer, *clips])
            merged.update(clips)
        else:
            yield index, [layer]
    if batch:
        yield selected[batch[0]], batch


def _visible_pixels(psd, index, layers):
    left = max(0, min(layer.left for layer in layers))
    top = max(0, min(layer.top for layer in layers))
    right = min(psd.width, max(layer.right for layer in layers))
    bottom = min(psd.height, max(layer.bottom for layer in layers))
    if left >= right or top >= bottom:
        return None

    viewport = (left, top, right, bottom)
    layer = layers[0]
    parent = layer.parent
    if layer.clipping:
        # A clip whose base stays separate is clipped again at final composite.
        # Use the base alpha only for measuring the visible extent here.
        base = next((parent[i] for i in range(index - 1, -1, -1)
                     if not parent[i].clipping), None)
        if base is None or not base.is_visible():
            return None
        backdrop = base.composite(viewport=viewport, force=True, apply_icc=False)
        if backdrop is None:
            return None
        try:
            layer.clipping = False
            image = layer.composite(viewport=viewport, force=True, apply_icc=False,
                                    layer_filter=lambda item: item is layer)
        finally:
            layer.clipping = True
    else:
        # Downsample touching pieces together so their shared edge stays opaque.
        # Leave parent opacity, masks and the ICC profile for the final composite.
        selected = set(layers)
        image = composite_pil(parent, color=1.0, alpha=0.0, viewport=viewport,
                              force=True, apply_icc=False, as_layer=False,
                              layer_filter=lambda item: item in selected)
    if image is None:
        return None
    rgba = image.convert("RGBA")
    alpha = rgba.getchannel("A")
    if layer.clipping:
        alpha = ImageChops.darker(alpha, backdrop.convert("RGBA").getchannel("A"))
    box = alpha.getbbox()
    if box is None:
        return None
    return left + box[0], top + box[1], rgba.crop(box)


@contextmanager
def half_open_layers(psd: PSDImage, paths: tuple[IndexPath, ...]):
    """Use one vertical pivot for all mouth parts, excluding transparent margins."""
    parts = []
    for index, layers in _batches(psd, paths):
        pixels = _visible_pixels(psd, index, layers)
        if pixels:
            parts.append((layers, index, *pixels))
    if not parts:
        yield
        return

    top = min(y for _, _, _, y, _ in parts)
    height = max(y + image.height for _, _, _, y, image in parts) - top
    target = (height + 1) // 2
    with ExitStack() as restore:
        for layers, index, x, y, image in parts:
            layer = layers[0]
            for extra in layers[1:]:
                restore.callback(setattr, extra, "visible", extra.visible)
                extra.visible = False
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
