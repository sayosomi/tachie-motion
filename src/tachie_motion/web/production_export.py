"""Render a complete v5 project into one new, exclusively published directory."""
from fractions import Fraction
from pathlib import Path
import re
import tempfile
from uuid import uuid4

from tachie_motion.psd.crop import scale_crop, write_fixed_crop_png
from tachie_motion.psd.tree import walk_layers
from tachie_motion.timeline.otio_json import write_otio
from tachie_motion.timeline.production import production_timeline
from tachie_motion.timeline.still_timing import wait_frames
from .aiueo_renderer import validate_psdtool_state
from .atomic_rename import rename_noreplace
from .preview_frame import file_identity
from .preset_preview import psd_snapshot_token
from .preset_utterance import export_preset_utterance, validated_snapshot
from .service import describe_wav, describe_wav_lab, local_file
from .solo_output import validate_media_basename


def _index(items, field="id"):
    if not isinstance(items, list):
        raise ValueError("一覧の形式が不正です")
    result = {}
    for item in items:
        key = item[field]
        if not isinstance(key, str) or not key or key in result:
            raise ValueError("IDが空か重複しています")
        result[key] = item
    return result


def _frames(raw, fps):
    if not re.fullmatch(r"(0|[1-9][0-9]{0,3})(\.[0-9]{1,6})?", raw):
        raise ValueError("待機秒数が不正です")
    seconds = Fraction(raw)
    if seconds > 3600:
        raise ValueError("待機秒数の上限を超えています")
    return wait_frames(seconds, fps) if seconds else 0


def _pose(preset, mode, collection, fps):
    timing = None
    if preset["blinkEnabled"]:
        config = collection["blinkTiming"]
        timing = {"seed": config["seed"]}
        for key in ("interval", "closed", "jitter", "phase"):
            timing[key + "_frames"] = (config[key + "Ms"] * fps + 500) // 1000
    if preset.get("mouthMotionEnabled") is False:
        mode = "none"
    if mode in ("open", "aiueo") and not preset.get(
            "openMouth" if mode == "open" else "aiueoMouth"):
        raise ValueError(f"「{preset['name']}」の{mode}口形が未設定です。口形を設定するか口パクを「なし」にしてください。")
    return dict(layers=preset["base"], mouth=preset.get("openMouth"),
                aiueo_mouth=preset.get("aiueoMouth"), mode=mode,
                blink_enabled=preset["blinkEnabled"], eyes=preset.get("eyes"),
                blink_timing=timing)


def _movie(row, animation, speaker, collection, presets, source, fps, divisor, path, labs):
    wav = row["wavPath"]
    identity = row["wav"]["source_identity"]
    mode = animation["lipModeOverride"] if speaker else "none"
    used = [animation["presetId"], *(point["presetId"] for point in animation["presetChanges"])]
    if all(presets[key].get("mouthMotionEnabled") is False for key in used):
        mode = "none"
    lab_id = None
    if mode in (None, "aiueo"):
        lab = describe_wav_lab(wav, identity)
        labs[row["id"]] = lab
        if lab["status"] == "invalid" or (mode == "aiueo" and lab["status"] != "valid"):
            raise ValueError("LABを確認してください。" + str(lab.get("reason") or "LABなし"))
        lab_id = lab["source_identity"]
        mode = "aiueo" if lab_id else "open"
    groups = collection.get("motionGroups", {})
    initial = _pose(presets[animation["presetId"]], mode, collection, fps)
    changes = [dict(sample=p["sample"], preset_id=p["presetId"],
                    **_pose(presets[p["presetId"]], mode, collection, fps))
               for p in animation["presetChanges"]]
    result = export_preset_utterance(
        psd_path=local_file(source["path"], ".psd"), fingerprint=source["fingerprint"],
        wav=local_file(wav, ".wav"), source_identity=identity, fps=fps, mov=path,
        otio=None, include_audio=speaker, scale_divisor=divisor, timeline_changes=changes,
        mouth_groups=groups.get("mouth"), eye_groups=groups.get("eyes"),
        lab_source_identity=lab_id, **initial)
    samples, rate = row["wav"]["samples"], row["wav"]["sample_rate"]
    if (result.get("warning") or result["sample_count"] != samples or
            result["sample_rate"] != rate or result["frames"] != (samples * fps + rate - 1) // rate):
        raise ValueError(result.get("warning") or "WAVと映像の長さが一致しません")


def _check_sources(rows, cast, labs):
    for row in rows:
        wav = describe_wav(row["wavPath"])
        if any(wav[k] != row["wav"][k] for k in ("samples", "sample_rate", "source_identity")):
            raise ValueError("登録後にWAVが変更されました")
        if row["id"] in labs and describe_wav_lab(
                row["wavPath"], wav["source_identity"]) != labs[row["id"]]:
            raise ValueError("書き出し中にLABが変更されました")
    identities = {}
    for character in cast:
        source = character["profile"]["source"]
        identities[character["id"]] = file_identity(local_file(source["path"], ".psd"))
        if psd_snapshot_token(source["path"]) != source["fingerprint"]:
            raise ValueError(f"「{character['name']}」のPSDが変更されました")
    return identities


def _validate_references(character, rows, opening, presets):
    first = character["openingWaitPresetId"]
    if first is not None and (not opening["enabled"] or first not in presets):
        raise ValueError("冒頭の待機表情が不正です")
    for wait in character["waitOverrides"]:
        if not rows[wait["wavId"]]["waitAfter"] or wait["presetId"] not in presets:
            raise ValueError("待機表情が不正です")
    for animation in character["animations"]:
        if animation["presetId"] not in presets or any(
                change["presetId"] not in presets for change in animation["presetChanges"]):
            raise ValueError("出演キャラにない表情が指定されています")


def _render(project, stage, destination, title):
    fps = project["fps"]
    if type(fps) is not int or fps not in (24, 30, 60):
        raise ValueError("FPSが不正です")
    divisor = {"original": 1, "half": 2, "quarter": 4}[project["exportResolution"]]
    cast, rows = project["characters"], project["wavs"]
    if not 1 <= len(cast) <= 16 or not 1 <= len(rows) <= 2000:
        raise ValueError("出演キャラとWAVを登録してください")
    actors, by_id = _index(cast), _index(rows)
    default = project["waitSeconds"]
    waits = {}
    opening = project["openingWait"]
    if opening["enabled"]:
        waits[None] = (_frames(opening["secondsOverride"] or default, fps), [])
    for row in rows:
        if row["speakerId"] is not None and row["speakerId"] not in actors:
            raise ValueError("話者が出演キャラに含まれていません")
        if row["waitAfter"]:
            waits[row["id"]] = (_frames(row["waitSecondsOverride"] or default, fps), [])
    waits = {k: pair for k, pair in waits.items() if pair[0]}
    movies, labs = {}, {}
    original = _check_sources(rows, cast, labs)
    for n, character in enumerate(cast, 1):
        source = character["profile"]["source"]
        collection = character["profile"]["collection"]
        presets = _index(collection["items"])
        animations = _index(character["animations"], "wavId")
        overrides = _index(character["waitOverrides"], "wavId")
        if animations.keys() != by_id.keys() or not overrides.keys() <= by_id.keys():
            raise ValueError("キャラ別のWAV指定が不正です")
        _validate_references(character, by_id, opening, presets)
        default_id = collection["defaultId"]
        if default_id not in presets:
            raise ValueError("既定の表情がありません")
        stills = {}
        for key, (_, images) in waits.items():
            override = (character["openingWaitPresetId"] if key is None
                        else overrides.get(key, {}).get("presetId"))
            preset_id = default_id if override is None else override
            if preset_id not in stills:
                psd, base = validated_snapshot(local_file(source["path"], ".psd"),
                                               source["fingerprint"], presets[preset_id]["base"])
                validate_psdtool_state(tuple(walk_layers(psd)), base, "待機")
                image = stage / f"wait_{n:02}_{len(stills)+1:03}.png"
                write_fixed_crop_png(psd, image)
                scale_crop(image, divisor)
                stills[preset_id] = image
            images.append(stills[preset_id])
        for i, row in enumerate(rows, 1):
            stem = re.sub(r'[/\\:*?"<>|\x00-\x1f]', "_", Path(row["wavPath"]).stem)
            stem = stem[:24].rstrip(" .") or "WAV"
            name = validate_media_basename(f"{i:04}_{n:02}_{character['name'][:18]}_{stem}")
            movie = stage / (name + ".mov")
            try:
                _movie(row, animations[row["id"]], row["speakerId"] == character["id"],
                       collection, presets, source, fps, divisor, movie, labs)
            except (ValueError, KeyError, RuntimeError) as exc:
                raise ValueError(f"{character['name']}・{i}件目のWAV　{exc}") from exc
            movies[character["id"], row["id"]] = movie
    doc = production_timeline(title, fps, cast, rows, movies, waits, destination)
    write_otio(doc, stage / (title + ".otio"))
    if original != _check_sources(rows, cast, labs):
        raise ValueError("書き出し中にPSDが差し替えられました")
    return {"otio": str(destination / (title + ".otio")), "movies": len(movies),
            "stills": len(set(p for _, images in waits.values() for p in images))}


def export_production(project: dict, output_dir: str) -> dict:
    if project["version"] != 5 or project["format"] != "tachie-motion-project":
        raise ValueError("制作v5のプロジェクトが必要です")
    folder = Path(output_dir)
    if not folder.is_absolute() or not folder.is_dir():
        raise ValueError("既存の保存先フォルダを指定してください")
    folder = folder.resolve(strict=True)
    title = validate_media_basename(project["naming"]["projectName"])
    destination = folder / (title + "_" + uuid4().hex[:10])
    with tempfile.TemporaryDirectory(dir=folder, prefix=".tachie-v5-") as temp:
        stage = Path(temp)
        result = _render(project, stage, destination, title)
        rename_noreplace(stage, destination)
        return result
