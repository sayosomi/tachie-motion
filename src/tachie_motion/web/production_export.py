"""Render a complete v5 project into a stable, transactionally updated directory."""
from contextlib import nullcontext
from fractions import Fraction
import json
from pathlib import Path
import re
import tempfile

from . import resolve_link
from .batch_publish import STAGE_PREFIX

from tachie_motion.audio.volume import validate_clip_volume
from tachie_motion.timeline.otio_json import write_otio
from tachie_motion.timeline.placement import plan
from tachie_motion.timeline.production import production_timeline, speech_range
from tachie_motion.timeline.still_timing import wait_frames
from .selective_recipe import digest_regular_file
from .production_publish import clean_stage
from .production_history import ProductionHistory
from .production_wait import render_wait
from .png_motion import validate_png_preset
from .atomic_rename import rename_noreplace
from .preview_frame import file_identity
from .preset_preview import psd_snapshot_token
from .preset_utterance import export_preset_utterance
from .service import character_source, describe_wav, describe_wav_lab, local_file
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
    if motion := preset.get("pngMotion"):
        pose = dict(layers=preset["base"], mouth=None, aiueo_mouth=None, mode="none",
                    blink_enabled=False, eyes=None, blink_timing=None)
        if motion["kind"] == "loop" or mode == "talk":
            pose["png_motion"] = motion
        return pose
    if mode in ("open", "aiueo") and not preset.get(
            "openMouth" if mode == "open" else "aiueoMouth"):
        raise ValueError(f"「{preset['name']}」の{mode}口形が未設定です。口形を設定するか口パクを「なし」にしてください。")
    return dict(layers=preset["base"], mouth=preset.get("openMouth") if mode == "open" else None,
                aiueo_mouth=preset.get("aiueoMouth") if mode == "aiueo" else None, mode=mode,
                blink_enabled=preset["blinkEnabled"], eyes=preset.get("eyes") if preset["blinkEnabled"] else None,
                blink_timing=timing)


def _movie(row, animation, speaker, collection, presets, source, fps, divisor, name, labs, history, actor):
    wav = row["wavPath"]
    identity = row["wav"]["source_identity"]
    mode = animation["lipModeOverride"] if speaker else "none"
    used = [animation["presetId"], *(point["presetId"] for point in animation["presetChanges"])]
    if all(presets[key].get("mouthMotionEnabled") is False for key in used):
        mode = "none"
    png_talk = any(presets[key].get("pngMotion", {}).get("kind") == "talk" for key in used)
    if png_talk and mode != "none":
        if mode not in (None, "open"):
            raise ValueError("PNGのおしゃべりは口パク方式を「自動」か「なし」にしてください。")
        mode = "talk"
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
    payload = dict(
        psd_path=character_source(source["path"]), fingerprint=source["fingerprint"],
        wav=local_file(wav, ".wav"), source_identity=identity, fps=fps,
        otio=None, include_audio=speaker, scale_divisor=divisor, timeline_changes=changes,
        mouth_groups=groups.get("mouth"), eye_groups=groups.get("eyes"),
        lab_source_identity=lab_id, **initial)
    # Only volume-driven modes depend on gain. Keep old recipe keys at unity.
    if mode in ("open", "talk") and row.get("clipVolumeDb", 0):
        payload["clip_volume_db"] = float(row["clipVolumeDb"])
    settings = dict(payload)
    if mode == "none":
        settings["mouth_groups"] = None
    if not any(p["blink_enabled"] for p in [initial, *changes]):
        settings["eye_groups"] = None
    recipe = dict(kind="speech", actor=actor, row=row["id"], settings=settings,
                  psd=history.source(payload["psd_path"]), wav=history.source(payload["wav"]),
                  lab=history.source(payload["wav"].with_suffix(".lab")) if lab_id else None)

    if mode == "open":
        revision = history.open_revision(recipe)
        if revision is None:
            payload["smooth_open"] = False
        else:
            recipe["open_revision"] = revision

    def render(path):
        progress = history.progress
        result = export_preset_utterance(mov=path, **payload,
                                         progress=(progress, progress.token) if progress else None)
        samples, rate = row["wav"]["samples"], row["wav"]["sample_rate"]
        if (result.get("warning") or result["sample_count"] != samples or
                result["sample_rate"] != rate or result["frames"] != (samples * fps + rate - 1) // rate):
            raise ValueError(result.get("warning") or "WAVと映像の長さが一致しません")

    return history.materialize(name, recipe, render, ["speech", actor, row["id"]])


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
        identities[character["id"]] = file_identity(character_source(source["path"]))
        if psd_snapshot_token(source["path"]) != source["fingerprint"]:
            raise ValueError(f"「{character['name']}」の立ち絵が変更されました")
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


def _render(project, history, title, character_id, fresh, linked, exact, trash):
    stage, destination, progress = history.stage, history.destination, history.progress
    fps = project["fps"]
    if type(fps) is not int or fps not in (24, 30, 60):
        raise ValueError("FPSが不正です")
    divisor = {"original": 1, "half": 2, "quarter": 4}[project["exportResolution"]]
    cast, rows = project["characters"], project["wavs"]
    if not 1 <= len(cast) <= 16 or not 1 <= len(rows) <= 2000:
        raise ValueError("出演キャラとWAVを登録してください")
    actors, by_id = _index(cast), _index(rows)
    if character_id is not None:
        if character_id not in actors:
            raise ValueError("出演キャラを選択してください")
        cast = [actors[character_id]]
    default = project["waitSeconds"]
    waits = {}
    opening = project["openingWait"]
    if opening["enabled"]:
        waits[None] = (_frames(opening["secondsOverride"] or default, fps), [])
    for row in rows:
        speech_range(row, fps)
        validate_clip_volume(row.get("clipVolumeDb", 0))
        if row["speakerId"] is not None and row["speakerId"] not in actors:
            raise ValueError("話者が出演キャラに含まれていません")
        if row["waitAfter"]:
            waits[row["id"]] = (_frames(row["waitSecondsOverride"] or default, fps), [])
    waits = {k: pair for k, pair in waits.items() if pair[0]}
    layout = plan(rows, fps, waits, cast, character_id is None)
    if progress:
        progress.total = len(cast) * (len(rows) + len(waits))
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
        groups = collection.get("motionGroups", {})
        psd = character_source(source["path"])
        is_folder = psd.is_dir()
        for preset in presets.values():
            validate_png_preset(preset, is_folder)
        wait_slots = {}
        for key, (frames, _) in waits.items():
            override = (character["openingWaitPresetId"] if key is None
                        else overrides.get(key, {}).get("presetId"))
            preset_id = default_id if override is None else override
            wait_slots.setdefault((frames, preset_id), []).append(key)
        planned = []
        for (frames, preset_id), keys in wait_slots.items():
            pose = _pose(presets[preset_id], "none", collection, fps)
            recipe = dict(kind="wait", actor=character["id"], preset=preset_id,
                          psd=history.source(psd), source=psd, pose=pose, frames=frames,
                          eyes=groups.get("eyes") if pose["blink_enabled"] else None, fps=fps, divisor=divisor)
            history.reserve(recipe)
            planned.append((keys, recipe))
        for j, (keys, recipe) in enumerate(planned, 1):
            if progress:
                progress.item(f"{character['name']} · 待機 {j}")
            pose, frames = recipe["pose"], recipe["frames"]
            movie = history.materialize(
                f"wait_{n:02}_{j:04}.mov", recipe,
                lambda path: render_wait(path, psd, source["fingerprint"], pose, groups,
                                         frames, fps, divisor, progress),
                ["wait", character["id"], sorted(keys, key=lambda k: k or "")])
            for key in keys:
                waits[key][1].append(movie)
            if progress:
                progress.index += len(keys) - 1
        for i, row in enumerate(rows, 1):
            if progress:
                progress.item(f"{character['name']} · WAV {i}/{len(rows)}")
            stem = re.sub(r'[/\\:*?"<>|\x00-\x1f]', "_", Path(row["wavPath"]).stem)
            stem = stem[:24].rstrip(" .") or "WAV"
            name = validate_media_basename(f"{i:04}_{n:02}_{character['name'][:18]}_{stem}")
            try:
                movie = _movie(row, animations[row["id"]], row["speakerId"] == character["id"],
                       collection, presets, source, fps, divisor, name + ".mov", labs,
                       history, character["id"])
            except (ValueError, KeyError, RuntimeError) as exc:
                raise ValueError(f"{character['name']}・{i}件目のWAV　{exc}") from exc
            movies[character["id"], row["id"]] = movie
    if progress:
        progress.registry.update(progress.token, "OTIOと素材を検証中", 94, reset_frames=True)
    doc = production_timeline(title, fps, cast, rows, movies, waits, destination, stage,
                              include_unassigned=character_id is None, layout=layout)
    if linked:
        doc["metadata"][resolve_link.SNAPSHOT] = json.dumps(project, ensure_ascii=False, allow_nan=False)
    history.attach(doc)
    if history.link:
        history.link.check_layout(doc, exact)
    target = history.publication.target
    if not trash:
        write_otio(doc, stage / target.name)
        history.checked[stage / target.name] = digest_regular_file(stage / target.name)
        if linked and history.checked[stage / target.name].size > 128 * 1024 * 1024:
            raise ValueError("連携OTIOが上限を超えます。")
    if original != _check_sources(rows, cast, labs):
        raise ValueError("書き出し中に立ち絵が差し替えられました")
    history.verify()
    if trash:
        return resolve_link.move_verified(history.link, history.checked, trash)
    if progress:
        progress.registry.finalizing(progress.token, "MOVとOTIOを保存中")
    warning = None
    if fresh:
        rename_noreplace(stage, destination)
    else:
        warning = history.publication.publish(stage, history.checked)
    return {**({"revision": resolve_link.revision(doc)} if linked else {}),
            "otio": str(target), "movies": len(movies), "warning": warning,
            "waits": len(history.records) - len(movies), "reused": history.reused,
            "rendered": len(history.records) - history.reused}


def export_production(project: dict, output_dir: str, character_id=None, reuse=True, progress=None,
                      *, link=None, exact=False, trash=None) -> dict:
    if project["version"] != 5 or project["format"] != "tachie-motion-project":
        raise ValueError("制作v5のプロジェクトが必要です")
    folder = Path(output_dir)
    if not folder.is_absolute() or not folder.is_dir():
        raise ValueError("既存の保存先フォルダを指定してください")
    folder = folder.resolve(strict=True)
    title = validate_media_basename(project["naming"]["projectName"])
    destination = folder / title
    if destination.is_symlink() or (destination.exists() and not destination.is_dir()):
        raise ValueError("制作名と同名のファイルまたはリンクがあります")
    fresh = not destination.exists()
    linked = link is not None
    if linked and (character_id is not None or not reuse):
        raise ValueError("連携には全員分・変更分だけ生成を指定してください。")
    if (exact or trash) and (not linked or fresh):
        raise ValueError("既存の連携作品が必要です。")
    with resolve_link.locked_folder(destination) if linked and not fresh else nullcontext():
        prior = resolve_link.prepare_link(project, destination, fresh, link) if linked else None
        stage = Path(tempfile.mkdtemp(dir=folder if fresh else destination, prefix=STAGE_PREFIX))
        history = None
        try:
            history = ProductionHistory(stage, destination, title, reuse, character_id, progress,
                                        link=prior, check_only=bool(trash), exact=exact)
            if history.publication.linked != (prior is not None):
                raise ValueError("連携専用の書き出し先です。Resolveから開いてください。")
            if prior and (set(history.publication.before) != {prior.path} or
                          resolve_link.read_link(prior.path).revision != prior.revision):
                raise ValueError("連携履歴が変わりました。")
            return _render(project, history, title, character_id, fresh, linked, exact, trash)
        finally:
            if stage.exists():
                clean_stage(stage, history.checked if history else {})
