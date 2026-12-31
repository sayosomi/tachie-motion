"""Translate Resolve's fixed clip volume. Never copy arbitrary effect metadata."""
import struct

from tachie_motion.audio.volume import validate_clip_volume


VOLUME_EFFECT = "Fairlight Clip Volume and Fades"


def otio_volume(effects: list) -> float | None:
    """Called only for clips whose effects passed the timeline subset check."""
    if not effects:
        return 0
    if len(effects) != 1:
        raise ValueError("クリップ音量の設定が重複しています。")
    meta = effects[0]["metadata"]["Resolve_OTIO"]
    enabled = meta.get("Enabled", True)
    params = meta.get("Parameters", [])
    if type(enabled) is not bool or not isinstance(params, list):
        raise ValueError("OTIOのクリップ音量の形式が不正です。")
    if not all(isinstance(p, dict) for p in params):
        raise ValueError("OTIOのクリップ音量の形式が不正です。")
    volumes = [p for p in params if p.get("Parameter ID") == "volume"]
    if not enabled or not volumes:
        return 0
    if len(volumes) != 1:
        raise ValueError("クリップ音量の設定が重複しています。")
    volume = volumes[0]
    if volume.get("Key Frames", {}) != {}:
        return None
    return validate_clip_volume(volume.get("Parameter Value"))


def volume_effect(db: float) -> dict:
    """Resolve 21.2.2's native OTIO effect on the audio clip only."""
    param = {"Parameter ID": "volume", "Parameter Value": validate_clip_volume(db),
             "Default Parameter Value": 0.0, "Key Frames": {}, "Variant Type": "Double",
             "maxValue": 30.0, "minValue": -100.0}
    meta = {"Display Type": 1, "Effect Name": VOLUME_EFFECT, "Enabled": True,
            "Name": "Volume", "Parameters": [param], "Type": 62}
    return {"OTIO_SCHEMA": "Effect.1", "metadata": {"Resolve_OTIO": meta},
            "name": "", "effect_name": "Resolve Effect"}


def drt_volume(encoded: str | None) -> float | None:
    """Read the known Resolve 21.2.2 EffectFiltersBA volume slot only.

    Version 2 wraps a sequence of length-prefixed filters. The first filter
    is volume (0x7c), with gain (0x5f) first. Never search opaque payloads
    for byte patterns; another filter may also contain double values.
    """
    if not encoded:
        return 0
    try:
        data = bytes.fromhex(encoded)
    except ValueError:
        return None
    if len(data) < 8 or struct.unpack_from(">II", data) != (2, len(data) - 8):
        return None
    if data[8:10] != b"\x80\x0a":
        return None
    # A fixed gain uses a one-byte filter length. Larger envelopes are
    # outside the verified subset (e.g. keyframes).
    if len(data) < 11 or data[10] >= 128 or len(data) < 11 + data[10]:
        return None
    volume = data[11:11 + data[10]]
    if volume.startswith(b"\x08\x7c\x10\x00"):  # Disabled in the Inspector.
        return 0
    empty_slot = b"\x4a\x00"
    if volume == b"\x08\x7c" + empty_slot * 5:
        return 0
    fixed = bytes.fromhex("087c4a0f085f1a0b0a0911")
    if not volume.startswith(fixed) or volume[len(fixed) + 8:] != empty_slot * 4:
        return None
    return validate_clip_volume(struct.unpack_from("<d", volume, len(fixed))[0])
