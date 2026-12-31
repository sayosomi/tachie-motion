"""Synthetic Resolve ZIP and equivalent OTIO. No user project files."""
from io import BytesIO
from pathlib import Path
import struct
import tempfile
import unittest
import wave
from xml.sax.saxutils import escape
import zipfile

from fastapi.testclient import TestClient

from tachie_motion.timeline.drt_import import read_drt
from tachie_motion.timeline.otio_json import _clip, _range, _time
from tachie_motion.timeline.production import production_timeline
from tachie_motion.web.app import app
from tachie_motion.web.service import describe_wav


def drt(path, *, second=86424, duplicate=False, length=45, fps=24, item="Sm2TiAudioClip",
        filters=("", "")):
    def clip(position, start):
        effect = filters[0 if start else 1]
        return f"""<Element><{item}><Start>{position}</Start><Duration>12</Duration>
            <EffectFiltersBA>{effect}</EffectFiltersBA>
            <In>{start}</In><MediaFilePath>{escape(str(path))}</MediaFilePath></{item}></Element>"""
    pool = f"""<Sm2MpFolder><Sm2Sequence DbId="abc">
        <MediaExtents>{struct.pack('<dd', 3600, length / fps).hex()}</MediaExtents>
        <FrameRate>{struct.pack('<dd', fps, 0).hex()}</FrameRate>
        <ListMgt::LmVersionTable/></Sm2Sequence></Sm2MpFolder>"""
    container = f"""<Sm2SequenceContainer><AudioTrackVec><Element><Sm2TiTrack>
        <Sequence>abc</Sequence><Flags>0</Flags><Items>
        {clip(second, '')}{clip(86403, 6)}
        </Items></Sm2TiTrack></Element></AudioTrackVec></Sm2SequenceContainer>"""
    stream = BytesIO()
    with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("MediaPool/Master/MpFolder.xml", pool)
        archive.writestr("SeqContainer/abc.xml", container)
        if duplicate:
            archive.writestr("SeqContainer/other.xml", container)
    return stream.getvalue()


class DrtTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.path = self.root / "声 & 1.wav"
        with wave.open(str(self.path), "wb") as stream:
            stream.setparams((1, 2, 48000, 0, "NONE", ""))
            stream.writeframes(bytes(24000) + b"\x10\x00" * 24000 + bytes(24000))
        self.client = TestClient(app, base_url="http://127.0.0.1")

    def test_drt_and_otio_have_the_same_placement_and_preview(self):
        url = "/api/production/import-timeline"
        headers = {"Content-Type": "application/octet-stream"}
        data = drt(self.path)
        self.assertEqual(self.client.post(url, content=data, headers={
            **headers, "Origin": "https://example.org"}).status_code, 403)
        self.assertEqual(self.client.post("/api/wav", content=data, headers=headers).status_code, 415)
        parsed = self.client.post(url, content=data, headers=headers).json()
        self.assertEqual(parsed["openingWait"]["secondsOverride"], "0.125")
        self.assertEqual([r["waitSecondsOverride"] for r in parsed["wavs"]], ["0.375", "0.375"])
        def gap(n):
            return dict(OTIO_SCHEMA="Gap.1", source_range=_range(n, 24))
        def clip(start):
            item = _clip("test", self.path, 24, 24)
            item["source_range"] = dict(_range(12, 24), start_time=_time(start, 24))
            item["effects"] = [dict(OTIO_SCHEMA="Effect.1", metadata={
                "Resolve_OTIO": {"Effect Name": "Fairlight Clip Volume and Fades"}})]
            return item
        track = dict(kind="Audio", OTIO_SCHEMA="Track.1",
                     children=[gap(3), clip(6), gap(9), clip(0), gap(9)])
        otio = dict(OTIO_SCHEMA="Timeline.1", global_start_time=_time(86400, 24),
                    tracks=dict(OTIO_SCHEMA="Stack.1", children=[track]))
        self.assertEqual(self.client.post(url, json=otio).json(), parsed)
        first = parsed["wavs"][0]
        response = self.client.post("/api/wav-playback", json=dict(
            path=str(self.path), source_identity=first["wav"]["source_identity"],
            source_range=first["sourceRange"]))
        with wave.open(BytesIO(response.content)) as sound:
            self.assertEqual(sound.readframes(48000), b"\x10\x00" * 24000)

    def test_drt_gain_follows_each_occurrence_after_sort_and_trim(self):
        # Resolve 21.2.2, +6 dB with independent pan, then -3 dB.
        positive = ("0000000200000034800a1b087c4a0f085f1a0b0a091100000000000018404a004a004a004a00"
                    "0a140890014a0f08601a0b0a09110000000000003140")
        negative = "000000020000001e800a1b087c4a0f085f1a0b0a091100000000000008c04a004a004a004a00"
        disabled = "0000000200000020800a1d087c10004a0f085f1a0b0a091100000000000010404a004a004a004a00"
        neutral = "000000020000000f800a0c087c4a004a004a004a004a00"

        def read(*filters):
            return read_drt(drt(self.path, filters=filters), describe_wav, selected=[1])["wavs"]

        rows = read(positive, negative)
        self.assertEqual([(r["sourceRange"]["start"], r["clipVolumeDb"]) for r in rows],
                         [(6, 6.0), (0, -3.0)])
        self.assertEqual(read(disabled, neutral), read("", ""))
        for row in read(negative[:-2], negative.replace("087c", "0880")):
            self.assertTrue(row["volumeSkipped"])
            self.assertNotIn("clipVolumeDb", row)
        with self.assertRaisesRegex(ValueError, "音量"):
            read(negative.replace("00000000000008c0", struct.pack("<d", float("nan")).hex()), "")

    def test_preview_rounds_both_source_boundaries_at_32_khz(self):
        with wave.open(str(self.path), "wb") as stream:
            stream.setparams((1, 2, 32000, 0, "NONE", ""))
            stream.writeframes(bytes(2 * 32000))
        row = read_drt(drt(self.path), describe_wav)["wavs"][0]
        # Frames 2..4 map to samples 2667..5333, not 2667 + round(2 * 32000/24).
        response = self.client.post("/api/wav-playback", json=dict(
            path=str(self.path), source_identity=row["wav"]["source_identity"],
            source_range=dict(start=2, duration=2, rate=24)))
        with wave.open(BytesIO(response.content)) as sound:
            self.assertEqual(sound.getnframes(), 2666)

    def test_trim_applies_to_video_and_speaker_once(self):
        row = read_drt(drt(self.path), describe_wav)["wavs"][0]
        row.update(id="x", speakerId="a")
        movies = {}
        for actor in ("a", "b"):
            movie = self.root / (actor + ".mov")
            movie.touch()
            movies[actor, "x"] = movie
        doc = production_timeline("test", 24, [dict(id=i, name=i) for i in ("a", "b")],
                                  [row], movies, {}, self.root, self.root / "stage", include_unassigned=True)
        tracks = doc["tracks"]["children"]
        self.assertEqual(len(tracks), 3)
        for track in tracks:
            item, = track["children"]
            self.assertEqual(item["source_range"], dict(_range(12, 24), start_time=_time(6, 24)))
        def target(track):
            return track["children"][0]["media_references"]["DEFAULT_MEDIA"]["target_url"]
        self.assertEqual(target(tracks[2]), target(tracks[0]))
        self.assertNotEqual(target(tracks[2]), target(tracks[1]))

    def test_invalid_or_ambiguous_drt_is_rejected(self):
        for data in [b"not a zip", drt(self.path, duplicate=True), drt(self.path, second=86414),
                     drt(self.path, length=34), drt(self.path, fps=25), drt(self.path, item="Transition")]:
            with self.assertRaises(ValueError):
                read_drt(data, describe_wav)
