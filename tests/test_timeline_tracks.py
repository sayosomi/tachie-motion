"""Both Resolve formats must filter before inspecting any external media."""
from io import BytesIO
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch
import wave
from xml.sax.saxutils import escape
import zipfile

from fastapi.testclient import TestClient

from tachie_motion.timeline.otio_json import _clip, _range, _time, _track
from tachie_motion.web.app import app
from tachie_motion.web.service import describe_wav


def make_otio(path, first=18):
    tracks = [_track("video", "Video", None)]
    for name, start, wav in [("声", first, path), ("BGM", 0, path.with_suffix(".mp3")),
                              ("声", 3, path), ("", None, path)]:
        track = _track(name, "Audio", None)
        tracks.append(track)
        track["children"] = []
        if start is not None:
            clip = _clip("voice", path, 30, 30)
            clip["media_references"]["DEFAULT_MEDIA"]["target_url"] = str(wav)
            clip["source_range"] = _range(12, 30)
            track["children"] = [dict(OTIO_SCHEMA="Gap.1", source_range=_range(start, 30)), clip]
    return dict(OTIO_SCHEMA="Timeline.1", global_start_time=_time(108000, 30),
                tracks=dict(OTIO_SCHEMA="Stack.1", children=tracks))


def make_drt(path, first=18):
    pool = f"""<Sm2MpFolder><Sm2Sequence DbId="abc">
        <MediaExtents>{struct.pack('<dd', 3600, 1).hex()}</MediaExtents>
        <FrameRate>{struct.pack('<dd', 30, 0).hex()}</FrameRate>
        </Sm2Sequence></Sm2MpFolder>"""
    tracks = []
    for name, start, wav in [("声", first, path), ("BGM", 0, path.with_suffix(".mp3")),
                              ("声", 3, path), ("", None, path)]:
        item = "" if start is None else f"""<Element><Sm2TiAudioClip>
          <Start>{108000+start}</Start><Duration>12</Duration>
          <MediaFilePath>{escape(str(wav))}</MediaFilePath></Sm2TiAudioClip></Element>"""
        tracks.append(f"""<Element><Sm2TiTrack><UserDefinedName>{name}</UserDefinedName>
            <Sequence>abc</Sequence><Items>{item}</Items></Sm2TiTrack></Element>""")
    container = f"<Sm2SequenceContainer><AudioTrackVec>{''.join(tracks)}</AudioTrackVec></Sm2SequenceContainer>"
    stream = BytesIO()
    with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("MediaPool/Master/MpFolder.xml", pool)
        archive.writestr("SeqContainer/abc.xml", container)
    return stream.getvalue()


class TrackTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name).resolve() / "test.wav"
        with wave.open(str(path), "wb") as stream:
            stream.setparams((1, 2, 48000, 0, "NONE", ""))
            stream.writeframes(bytes(96000))
        self.path = path
        self.inputs = [dict(json=make_otio(path)),
                       dict(content=make_drt(path), headers={"Content-Type": "application/octet-stream"})]
        self.url = "/api/production/import-timeline"
        self.client = TestClient(app, base_url="http://127.0.0.1")

    def test_overlap_is_checked_only_for_the_selection(self):
        doc = self.inputs[0]["json"]
        doc["tracks"]["source_range"] = _range(30, 30)
        doc["tracks"]["children"][1]["children"][0]["source_range"] = _range(5, 30)
        overlap = self.client.post(self.url+"?track=1&track=3", json=doc)
        self.assertEqual(overlap.status_code, 200)
        other = self.client.post(self.url+"?track=1&track=3", content=make_drt(self.path, 5),
                                 headers={"Content-Type": "application/octet-stream"})
        self.assertEqual(overlap.json(), other.json())
        rows = other.json()["wavs"]
        self.assertEqual([(r["track"], r["timelineStart"], r["waitSecondsOverride"]) for r in rows],
                         [(3, 3, None), (1, 5, "0.433333")])
        single = self.client.post(self.url+"?track=3", json=doc).json()
        self.assertEqual(single["wavs"][0]["waitSecondsOverride"], "0.5")

    def test_list_and_select_with_duplicate_names_empty_track_and_non_wav(self):
        for data in self.inputs:
            with self.subTest(kind=next(iter(data))), patch(
                    "tachie_motion.web.timeline_import.describe_wav", wraps=describe_wav) as inspect:
                result = self.client.post(self.url+"?list_tracks=true", **data)
                inspect.assert_not_called()
                self.assertEqual(result.json(), dict(fps=30, tracks=[
                    dict(number=1, name="声", count=1), dict(number=2, name="BGM", count=1),
                    dict(number=3, name="声", count=1), dict(number=4, name="", count=0)]))
                result = self.client.post(self.url+"?track=1&track=3", **data).json()
                inspect.assert_called_once()
                self.assertEqual([r["track"] for r in result["wavs"]], [3, 1])
                self.assertEqual(result["openingWait"]["secondsOverride"], "0.1")
                self.assertEqual(result["wavs"][0]["waitSecondsOverride"], "0.1")
                only = self.client.post(self.url+"?track=1", **data).json()
                self.assertEqual(only["openingWait"]["secondsOverride"], "0.6")
                self.assertEqual(len(only["wavs"]), 1)

    def test_selection_preserves_implicit_stack_tail_without_opening_other_media(self):
        doc = self.inputs[0]["json"]
        tracks = doc["tracks"]["children"]
        # A1 lasts 30 frames, A3 ends at frame 15. A1 may be offline.
        tracks[1]["children"][1]["media_references"]["DEFAULT_MEDIA"]["target_url"] = "missing.wav"
        with patch("tachie_motion.web.timeline_import.describe_wav", wraps=describe_wav) as inspect:
            result = self.client.post(self.url+"?track=3", json=doc)
            inspect.assert_called_once_with(str(self.path))
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()["wavs"][0]["waitSecondsOverride"], "0.5")
        self.assertEqual(result.json(), self.client.post(self.url+"?track=3", **self.inputs[1]).json())

        # Use only edit durations, even for video with no linked media.
        tracks[0]["children"] = [dict(OTIO_SCHEMA="Gap.1", source_range=_range(6, 30)),
                                 dict(OTIO_SCHEMA="Clip.2", source_range=_range(39, 30))]
        video = self.client.post(self.url+"?track=3", json=doc).json()
        self.assertEqual(video["wavs"][0]["waitSecondsOverride"], "1")
        doc["tracks"]["source_range"] = _range(30, 30)
        self.assertEqual(self.client.post(self.url+"?track=3", json=doc).json(), result.json())

    def test_excluded_audio_can_end_between_frames(self):
        doc = self.inputs[0]["json"]
        clip = doc["tracks"]["children"][2]["children"][1]
        clip["source_range"] = None
        clip["media_references"]["DEFAULT_MEDIA"]["available_range"] = _range(72001, 48000)
        result = self.client.post(self.url+"?track=3", json=doc)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()["wavs"][0]["waitSecondsOverride"], "1")

    def test_bad_selection_does_not_fall_back_to_all(self):
        for data in self.inputs:
            for selection in ["track=2", "track=4", "track=1&track=1", "track=1&track=5", "track=0"]:
                with self.subTest(selection=selection):
                    self.assertEqual(self.client.post(self.url+"?"+selection, **data).status_code, 400)
