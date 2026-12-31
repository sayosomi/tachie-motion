"""Read a single Resolve timeline in memory, without extracting its ZIP."""
from fractions import Fraction
from io import BytesIO
import re
import struct
import xml.etree.ElementTree as ET
import zipfile
import zlib

from .audio_import import AudioClip, choose_tracks, import_rows, track_summary, wav_path
from .clip_volume import drt_volume


def _xml(archive, info):
    if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
        raise ValueError("DRTの圧縮形式に対応していません。")
    content = archive.read(info).decode("utf-8-sig")
    if "<!DOCTYPE" in content or "<!ENTITY" in content:
        raise ValueError("DRTのXML形式に対応していません。")
    # Resolve writes C++ qualified names such as ListMgt::LmVersionTable
    # as tags. Only repair those tag names, never paths or other text.
    return ET.fromstring(re.sub(r"(<[/]?[\w]+)::", r"\1_", content))


def _sequence(data):
    with zipfile.ZipFile(BytesIO(data)) as archive:
        files = archive.infolist()
        if len(files) > 1024 or sum(i.file_size for i in files) > 64_000_000:
            raise ValueError("DRTの展開サイズまたは項目数が上限を超えています。")
        containers = [i for i in files if re.fullmatch(r"SeqContainer/[^/]+\.xml", i.filename)]
        if len(containers) != 1:
            raise ValueError("タイムラインが1つのDRTを選んでください。")
        container = _xml(archive, containers[0])
        sequences = [seq for i in files if i.filename.startswith("MediaPool/")
                     and i.filename.endswith("/MpFolder.xml")
                     for seq in _xml(archive, i).iter("Sm2Sequence")]
        if container.tag != "Sm2SequenceContainer" or len(sequences) != 1:
            raise ValueError("DRTのタイムラインを特定できません。")
        return sequences[0], container


def _frame(seconds, fps):
    value = seconds * fps
    if not 0 <= value < 2**53 or abs(value - round(value)) > 0.00001:
        raise ValueError("DRTの時間範囲が不正です。")
    return round(value)


def _read(data, selected, list_tracks):
    sequence, container = _sequence(data)
    rate, _ = struct.unpack("<dd", bytes.fromhex(sequence.findtext("FrameRate")))
    if rate not in (24, 30, 60):
        raise ValueError("対応するタイムラインは24・30・60 fpsです。")
    fps = int(rate)
    # MediaExtents stores the timecode origin and length in seconds.
    start, length = struct.unpack("<dd", bytes.fromhex(sequence.findtext("MediaExtents")))
    origin = _frame(start, fps)
    end = _frame(length, fps)
    tracks = container.findall("./AudioTrackVec/Element")
    if list_tracks:
        return dict(fps=fps, tracks=[
            track_summary(number, entry.findtext("./Sm2TiTrack/UserDefinedName"),
                          len(entry.findall("./Sm2TiTrack/Items/Element")))
            for number, entry in enumerate(tracks, 1)
        ])
    clips = []
    for number, element in choose_tracks(tracks, selected):
        if len(element) != 1 or element[0].tag != "Sm2TiTrack":
            raise ValueError("DRTの音声トラックに未対応の項目があります。")
        track = element[0]
        if track.findtext("Sequence") != sequence.get("DbId") or int(track.findtext("Flags") or 0):
            raise ValueError("DRTに未対応の音声トラック設定があります。")
        for entry in track.findall("./Items/Element"):
            if len(entry) != 1 or entry[0].tag != "Sm2TiAudioClip":
                raise ValueError("DRTの音声トラックにはWAVだけを配置してください。")
            item = entry[0]
            position = int(item.findtext("Start")) - origin
            count = int(item.findtext("Duration"))
            offset = int(item.findtext("In") or 0)
            if (position < 0 or count <= 0 or position + count > end or offset < 0
                    or int(item.findtext("Flags") or 0)):
                raise ValueError("DRTの音声の範囲またはクリップ設定に対応していません。")
            path = wav_path(item.findtext("MediaFilePath"))
            if len(clips) >= 2000:
                raise ValueError("WAVは2000件まで取り込めます。")
            clips.append(AudioClip(Fraction(position, fps), Fraction(count, fps),
                                   path, Fraction(offset, fps), number,
                                   drt_volume(item.findtext("EffectFiltersBA"))))
    return clips, Fraction(end, fps), fps


def read_drt(data, inspect_wav, *, list_tracks=False, selected=None):
    try:
        result = _read(data, selected, list_tracks)
        if list_tracks:
            return result
        clips, end, fps = result
    except (zipfile.BadZipFile, zlib.error, ET.ParseError, struct.error, TypeError,
            RuntimeError, EOFError, UnicodeError, OverflowError, OSError, LookupError) as exc:
        raise ValueError("DRTのタイムラインを解析できません。OTIOでもお試しください。") from exc
    return import_rows(clips, end, fps, inspect_wav, include_track=selected is not None)
