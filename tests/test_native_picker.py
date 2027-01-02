"""Native Finder picker safety and parsing, using synthetic data only."""

from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import subprocess
import threading

# Security checks are mandatory: missing httpx2/Starlette test dependencies
# must FAIL rather than silently skipping the entire picker API test class.
from fastapi.testclient import TestClient
import httpx2  # noqa: F401; required by the repository Web test environment

from tachie_motion.web.native_picker import (
    PickerUnavailable, choose_local_source,
)


class NativeDialogTests(unittest.TestCase):
    def test_png_folder_uses_folder_dialog_and_rejects_file(self):
        with tempfile.TemporaryDirectory() as temp, patch(
            "tachie_motion.web.native_picker.sys.platform", "darwin",
        ), patch("tachie_motion.web.native_picker.subprocess.run") as launch:
            folder = Path(temp) / "立ち絵 差分"
            folder.mkdir()
            launch.return_value = subprocess.CompletedProcess([], 0, (str(folder) + "/\n").encode(), b"")
            self.assertEqual(choose_local_source("png_folder")["path"], str(folder) + "/")
            self.assertIn("choose folder", launch.call_args.args[0][2])
            image = folder / "image.png"
            image.touch()
            launch.return_value = subprocess.CompletedProcess([], 0, str(image), "")
            with self.assertRaises(PickerUnavailable):
                choose_local_source("png_folder")

    def test_filename_keeps_nfd_and_spaces_and_no_extra_trimming(self):
        with tempfile.TemporaryDirectory() as temp:
            original = Path(temp) / "あんこもん た\u3099んもん.psd"
            original.write_bytes(b"synthetic")
            with patch("tachie_motion.web.native_picker.sys.platform", "darwin"), patch(
                "tachie_motion.web.native_picker.subprocess.run",
                return_value=subprocess.CompletedProcess(
                    args=["osascript"], returncode=0, stdout=str(original) + "\n", stderr="",
                ),
            ) as launch:
                result = choose_local_source("psd")
            self.assertEqual(result, {"status": "selected", "path": str(original)})
            self.assertEqual(original.read_bytes(), b"synthetic")
            args = launch.call_args.args[0]
            self.assertEqual(args[0], "osascript")
            self.assertNotIn("shell", launch.call_args.kwargs)

    def test_multi_wav_paths_keep_unicode_and_embedded_newlines(self):
        with tempfile.TemporaryDirectory() as temp:
            first = Path(temp) / "音声 た\u3099んもん.wav"
            second = Path(temp) / "line\nnext.wav"
            first.write_bytes(b"synthetic")
            second.write_bytes(b"synthetic")
            with patch("tachie_motion.web.native_picker.sys.platform", "darwin"), patch(
                "tachie_motion.web.native_picker.subprocess.run",
                return_value=subprocess.CompletedProcess(
                    ["osascript"], 0, stdout=str(first) + "\0" + str(second) + "\n",
                    stderr="",
                ),
            ) as invocation:
                result = choose_local_source("wav", multiple=True)
            self.assertEqual(result, {"status": "selected", "paths": [str(first), str(second)]})
            script = invocation.call_args.args[0][2]
            self.assertIn("multiple selections allowed", script)
            self.assertIn("ASCII character 0", script)
            self.assertEqual(first.read_bytes(), b"synthetic")
            self.assertEqual(second.read_bytes(), b"synthetic")
            with self.assertRaises(ValueError):
                choose_local_source("psd", multiple=True)

    def test_mac_finder_byte_output_preserves_cr_inside_name_and_nfd(self):
        with tempfile.TemporaryDirectory() as temp:
            first = Path(temp) / "あんこもん た\u3099\r声.wav"
            second = Path(temp) / "line\nnext.wav"
            first.write_bytes(b"synthetic")
            second.write_bytes(b"synthetic")
            output = (str(first) + "\0" + str(second) + "\n").encode("utf-8")
            with patch("tachie_motion.web.native_picker.sys.platform", "darwin"), patch(
                "tachie_motion.web.native_picker.subprocess.run",
                return_value=subprocess.CompletedProcess(
                    ["osascript"], 0, stdout=output, stderr=b"",
                ),
            ) as invocation:
                result = choose_local_source("wav", multiple=True)
            self.assertEqual(result, {"status": "selected", "paths": [str(first), str(second)]})
            self.assertIs(invocation.call_args.kwargs["text"], False)
            self.assertEqual(first.read_bytes(), b"synthetic")

    def test_mac_finder_byte_error_handles_cancel_without_path_leak(self):
        with patch("tachie_motion.web.native_picker.sys.platform", "darwin"), patch(
            "tachie_motion.web.native_picker.subprocess.run",
            return_value=subprocess.CompletedProcess(
                ["osascript"], 1, stdout=b"", stderr=b"User canceled. (-128)",
            ),
        ):
            self.assertEqual(choose_local_source("wav", multiple=True), {"status": "cancelled"})
        with patch("tachie_motion.web.native_picker.sys.platform", "darwin"), patch(
            "tachie_motion.web.native_picker.subprocess.run",
            return_value=subprocess.CompletedProcess(
                ["osascript"], 0, stdout=b"\xff", stderr=b"",
            ),
        ):
            with self.assertRaisesRegex(PickerUnavailable, "UTF-8"):
                choose_local_source("wav", multiple=True)

    def test_start_folder_is_an_argument_and_never_script_source(self):
        with tempfile.TemporaryDirectory() as temp:
            location = Path(temp) / "立ち絵 空白 た\u3099"
            location.mkdir()
            chosen = location / "顔.psd"
            chosen.write_bytes(b"synthetic")
            with patch("tachie_motion.web.native_picker.sys.platform", "darwin"), patch(
                "tachie_motion.web.native_picker.subprocess.run",
                return_value=subprocess.CompletedProcess(
                    ["osascript"], 0, stdout=str(chosen) + "\n", stderr="",
                ),
            ) as command:
                result = choose_local_source("psd", initial_dir=str(location))
            self.assertEqual(result["path"], str(chosen))
            args = command.call_args.args[0]
            self.assertEqual(args[-1], str(location))
            self.assertNotIn(str(location), args[2])
            self.assertIn("default location startFolder", args[2])
            self.assertIn("on run argv", args[2])

    def test_deleted_or_invalid_start_folder_falls_back(self):
        with tempfile.TemporaryDirectory() as temp:
            chosen = Path(temp) / "声.wav"
            chosen.write_bytes(b"synthetic")
            for invalid in (str(Path(temp) / "missing"), "relative", "", "\0invalid"):
                with self.subTest(invalid=invalid), patch(
                    "tachie_motion.web.native_picker.sys.platform", "darwin",
                ), patch(
                    "tachie_motion.web.native_picker.subprocess.run",
                    return_value=subprocess.CompletedProcess(
                        ["osascript"], 0, stdout=str(chosen) + "\n", stderr="",
                    ),
                ) as command:
                    self.assertEqual(choose_local_source("wav", initial_dir=invalid)["status"], "selected")
                    self.assertEqual(len(command.call_args.args[0]), 3)

    def test_cancelled_dialog_has_no_path(self):
        with patch("tachie_motion.web.native_picker.sys.platform", "darwin"), patch(
            "tachie_motion.web.native_picker.subprocess.run",
            return_value=subprocess.CompletedProcess(
                args=["osascript"], returncode=1,
                stdout="", stderr="execution error: User canceled. (-128)",
            ),
        ):
            self.assertEqual(choose_local_source("wav"), {"status": "cancelled"})

    def test_wrong_file_type_and_missing_file_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            incorrect = Path(temp) / "not-a-psd.txt"
            incorrect.write_text("synthetic")
            for path in (incorrect, Path(temp) / "missing.psd"):
                with self.subTest(path=path), patch(
                    "tachie_motion.web.native_picker.sys.platform", "darwin",
                ), patch("tachie_motion.web.native_picker.subprocess.run",
                    return_value=subprocess.CompletedProcess(["osascript"], 0,
                        stdout=str(path) + "\n", stderr="")):
                    with self.assertRaises(PickerUnavailable):
                        choose_local_source("psd")

    def test_existing_folder_allowed_and_unknown_kind_denied(self):
        with tempfile.TemporaryDirectory() as temp:
            with patch("tachie_motion.web.native_picker.sys.platform", "darwin"), patch(
                "tachie_motion.web.native_picker.subprocess.run",
                return_value=subprocess.CompletedProcess(["osascript"], 0,
                    stdout=str(Path(temp)) + "/\n", stderr=""),
            ):
                self.assertEqual(choose_local_source("output_dir")["status"], "selected")
            with self.assertRaises(ValueError):
                choose_local_source("other")  # type: ignore[arg-type]

    def test_not_mac_and_dialog_failure(self):
        with patch("tachie_motion.web.native_picker.sys.platform", "linux"):
            with self.assertRaises(PickerUnavailable):
                choose_local_source("psd")
        with patch("tachie_motion.web.native_picker.sys.platform", "darwin"), patch(
            "tachie_motion.web.native_picker.subprocess.run",
            side_effect=subprocess.TimeoutExpired(["osascript"], timeout=300),
        ):
            with self.assertRaises(PickerUnavailable):
                choose_local_source("psd")


class PickerApiTests(unittest.TestCase):
    def setUp(self):
        from tachie_motion.web.picker_app import app
        self.client = TestClient(app, base_url="http://127.0.0.1:8766",
                                 client=("127.0.0.1", 50000))
        self.origin = "http://127.0.0.1:8765"

    def post(self, kind="psd", headers=None):
        return self.client.post("/pick", json={"kind": kind},
            headers={"Origin": self.origin, "X-Tachie-Picker": "1", **(headers or {})})

    def test_alternate_editor_port_is_exclusive_and_opt_in(self):
        from tachie_motion.web.picker_app import app, editor_origins
        alternate = "http://127.0.0.1:8768"
        def health(origin):
            return self.client.get("/health", headers={"Origin": origin}).status_code
        self.assertEqual(health(alternate), 403)
        with patch.object(app.state, "editor_origins", editor_origins(8768)):
            self.assertEqual(health(alternate), 200)
            self.assertEqual(health(self.origin), 403)
            self.assertEqual(health("http://127.0.0.1:8767"), 403)
            self.assertEqual(health("https://example.ts.net:8768"), 403)

    def test_authorized_and_cancelled_pick(self):
        with patch("tachie_motion.web.picker_app.choose_local_source",
            return_value={"status": "selected", "path": "/tmp/test.psd"}) as choose:
            result = self.post()
            self.assertEqual(result.status_code, 200, result.text)
            self.assertEqual(result.json()["path"], "/tmp/test.psd")
            self.assertEqual(result.headers["access-control-allow-origin"], self.origin)
            choose.assert_called_once_with("psd", initial_dir=None)
        with patch("tachie_motion.web.picker_app.choose_local_source",
            return_value={"status": "cancelled"}):
            self.assertEqual(self.post().json(), {"status": "cancelled"})

    def test_png_folder_uses_authorized_picker(self):
        with patch("tachie_motion.web.picker_app.choose_local_source",
                   return_value={"status": "cancelled"}) as choose:
            self.assertEqual(self.post("png_folder").json(), {"status": "cancelled"})
            choose.assert_called_once_with("png_folder", initial_dir=None)

    def test_picker_api_passes_separate_source_directory(self):
        with tempfile.TemporaryDirectory() as temp, patch(
            "tachie_motion.web.picker_app.choose_local_source",
            return_value={"status": "selected", "path": "/tmp/test.wav"},
        ) as choose:
            response = self.client.post("/pick", json={
                "kind": "wav", "initial_dir": temp,
            }, headers={"Origin": self.origin, "X-Tachie-Picker": "1"})
            self.assertEqual(response.status_code, 200)
            choose.assert_called_once_with("wav", initial_dir=temp)

    def test_multi_wav_api_preserves_paths_and_rejects_other_kinds(self):
        paths = ["/tmp/あんこもん た\u3099.wav", "/tmp/other.wav"]
        with patch("tachie_motion.web.picker_app.choose_local_source",
                   return_value={"status": "selected", "paths": paths}) as choose:
            result = self.client.post("/pick", json={"kind": "wav", "multiple": True},
                headers={"Origin": self.origin, "X-Tachie-Picker": "1"})
            self.assertEqual(result.status_code, 200, result.text)
            self.assertEqual(result.json()["paths"], paths)
            choose.assert_called_once_with("wav", initial_dir=None, multiple=True)
            rejected = self.client.post("/pick", json={"kind": "psd", "multiple": True},
                headers={"Origin": self.origin, "X-Tachie-Picker": "1"})
            self.assertEqual(rejected.status_code, 422)
            choose.assert_called_once()

    def test_remote_host_origin_csrf_and_types_do_not_open_dialog(self):
        with patch("tachie_motion.web.picker_app.choose_local_source") as choose:
            for header in (
                {"Origin": "https://device.my-tailnet.ts.net:8443"},
                {"Origin": "https://evil.example"},
                {"Origin": "null"},
                {"Origin": ""},
                {"Host": "device.my-tailnet.ts.net:8443"},
                {"Host": "127.0.0.1:8765"},
                {"X-Tachie-Picker": ""},
                {"Content-Type": "text/plain"},
            ):
                with self.subTest(header=header):
                    self.assertNotEqual(self.post(headers=header).status_code, 200)
            self.assertEqual(self.post("invalid").status_code, 422)
            self.assertEqual(self.client.get("/pick", headers={
                "Origin": self.origin}).status_code, 404)
            self.assertEqual(self.client.get("/health").status_code, 403)
            choose.assert_not_called()

    def test_non_loopback_client_is_denied_without_dialog(self):
        from tachie_motion.web.picker_app import app
        remote = TestClient(app, base_url="http://127.0.0.1:8766",
                            client=("100.64.0.3", 50000))
        with patch("tachie_motion.web.picker_app.choose_local_source") as choose:
            reply = remote.post("/pick", json={"kind": "psd"}, headers={
                "Origin": self.origin, "X-Tachie-Picker": "1",
            })
            self.assertEqual(reply.status_code, 403)
            choose.assert_not_called()

    def test_busy_dialog_and_no_route_on_main_app(self):
        import tachie_motion.web.picker_app as picker_app
        from tachie_motion.web.app import app as main_app
        with patch.object(picker_app.dialog_lock, "locked", return_value=True), patch(
            "tachie_motion.web.picker_app.choose_local_source",
        ) as choose:
            self.assertEqual(self.post().status_code, 409)
            choose.assert_not_called()
        # Android Serve reaches only this main application on 8765.
        with TestClient(main_app, base_url="http://127.0.0.1:8765") as main:
            result = main.post("/pick", json={"kind": "psd"})
            self.assertEqual(result.status_code, 404)

    def test_concurrent_real_requests_do_not_open_two_dialogs(self):
        entered = threading.Event()
        release = threading.Event()
        responses = []
        errors = []

        def block_first(kind, *, initial_dir=None):
            entered.set()
            if not release.wait(timeout=5):
                raise AssertionError("Concurrent picker test timed out")
            return {"status": "cancelled"}

        def first():
            try:
                responses.append(self.post())
            except Exception as exc:
                errors.append(exc)

        with patch("tachie_motion.web.picker_app.choose_local_source",
                   side_effect=block_first) as choose:
            worker = threading.Thread(target=first, daemon=True)
            worker.start()
            try:
                self.assertTrue(entered.wait(timeout=5),
                                "First picker did not enter its dialog")
                second = self.post()
                self.assertEqual(second.status_code, 409, second.text)
            finally:
                release.set()
                worker.join(timeout=5)
            self.assertFalse(worker.is_alive())
            self.assertFalse(errors, errors)
            self.assertEqual(len(responses), 1)
            self.assertEqual(responses[0].status_code, 200)
            choose.assert_called_once_with("psd", initial_dir=None)

    def test_preflight_rejects_foreign_and_accepts_only_known_headers(self):
        origin = self.origin
        headers = {
            "Origin": origin, "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type,x-tachie-picker",
        }
        response = self.client.options("/pick", headers=headers)
        self.assertEqual(response.status_code, 204)
        self.assertEqual(response.headers["access-control-allow-origin"], origin)
        self.assertEqual(self.client.options("/pick", headers={
            **headers, "Access-Control-Request-Headers": "authorization",
        }).status_code, 403)
        self.assertEqual(self.client.options("/pick", headers={
            **headers, "Origin": "https://device.my-tailnet.ts.net:8443",
        }).status_code, 403)

    def test_dialog_error_is_http_503_without_path_leak(self):
        with patch("tachie_motion.web.picker_app.choose_local_source",
            side_effect=PickerUnavailable("dialog unavailable")):
            response = self.post()
            self.assertEqual(response.status_code, 503)
            self.assertEqual(response.json()["detail"], "dialog unavailable")



class MacLauncherTests(unittest.TestCase):
    """Launcher processes are mocked; no ports or user processes are touched."""

    @classmethod
    def setUpClass(cls):
        import importlib.util
        script = Path(__file__).resolve().parents[1] / "scripts" / "run_mac_web.py"
        spec = importlib.util.spec_from_file_location("picker_mac_launcher_test", script)
        assert spec is not None and spec.loader is not None
        cls.launcher = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.launcher)

    def test_open_reuses_only_a_ready_pair_for_the_requested_origin(self):
        launcher = self.launcher
        with patch.object(launcher.sys, "platform", "darwin"), patch.object(
            launcher, "healthy", return_value=True,
        ) as check, patch.object(launcher, "require_free") as free, patch.object(
            launcher, "open_editor",
        ) as browser, patch.object(launcher.subprocess, "Popen") as spawn:
            self.assertEqual(launcher.main(["--port", "8768", "--open"]), 0)
        check.assert_called_with("http://127.0.0.1:8766/health", picker=True, web_port=8768)
        browser.assert_called_once_with(8768)
        free.assert_not_called()
        spawn.assert_not_called()

    def test_open_does_not_reuse_a_web_server_without_its_picker(self):
        launcher = self.launcher
        with patch.object(launcher.sys, "platform", "darwin"), patch.object(
            launcher, "healthy", side_effect=[True, False],
        ), patch.object(launcher, "require_free", side_effect=RuntimeError("busy")), patch.object(
            launcher, "open_editor",
        ) as browser:
            self.assertEqual(launcher.main(["--open"]), 1)
        browser.assert_not_called()

    def test_open_starts_both_children_and_waits_for_readiness(self):
        from unittest.mock import Mock
        launcher = self.launcher
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (root / "frontend" / "node_modules").mkdir(parents=True)
        self.enterContext(patch.object(launcher, "ROOT", root))
        self.enterContext(patch("tachie_motion.web.resolve_bridge.INBOX", root / "not-installed"))
        web, picker = Mock(), Mock()
        web.poll.return_value = picker.poll.return_value = None
        with patch.object(launcher.sys, "platform", "darwin"), patch.object(
            launcher, "ready", side_effect=[False, False, True],
        ) as ready, patch.object(launcher, "require_free"), patch.object(
            launcher.subprocess, "run",
        ) as run, patch.object(launcher.subprocess, "Popen", side_effect=[web, picker]) as spawn, patch.object(
            launcher.time, "sleep", side_effect=[None, KeyboardInterrupt],
        ):
            self.assertEqual(launcher.main(["--port", "8768", "--open"]), 0)
        self.assertEqual(ready.call_count, 3)
        self.assertEqual(spawn.call_count, 2)
        self.assertEqual(run.call_args.args[0], ["/usr/bin/open", "-a", "Google Chrome", "http://127.0.0.1:8768/"])
        web.terminate.assert_called_once()
        picker.terminate.assert_called_once()

    def test_busy_socket_is_rejected_without_touching_occupant(self):
        import socket
        with socket.socket() as occupant:
            occupant.bind(("127.0.0.1", 0))
            occupant.listen()
            with self.assertRaisesRegex(RuntimeError, "already in use"):
                self.launcher.require_free(occupant.getsockname()[1])
            # The occupant is still listening.
            self.assertEqual(occupant.fileno() >= 0, True)

    def test_second_child_spawn_failure_stops_owned_first_child(self):
        from unittest.mock import Mock
        web = Mock()
        web.poll.return_value = None
        web.wait.return_value = 0
        with patch.object(self.launcher.sys, "platform", "darwin"), patch.object(
            self.launcher, "require_free",
        ), patch("pathlib.Path.is_dir", return_value=True), patch.object(
            self.launcher.subprocess, "run",
        ), patch.object(self.launcher.subprocess, "Popen",
            side_effect=[web, OSError("picker launch failed")]):
            self.assertEqual(self.launcher.main(), 1)
        web.terminate.assert_called_once()
        web.kill.assert_not_called()

    def test_unexpected_child_exit_cleans_only_owned_live_child(self):
        from unittest.mock import Mock
        web = Mock()
        picker = Mock()
        web.poll.return_value = 1
        picker.poll.return_value = None
        picker.wait.return_value = 0
        with patch.object(self.launcher.sys, "platform", "darwin"), patch.object(
            self.launcher, "require_free",
        ), patch("pathlib.Path.is_dir", return_value=True), patch.object(
            self.launcher.subprocess, "run",
        ), patch.object(self.launcher.subprocess, "Popen",
            side_effect=[web, picker]):
            self.assertEqual(self.launcher.main(), 1)
        web.terminate.assert_not_called()
        picker.terminate.assert_called_once()
        picker.kill.assert_not_called()


class FinderDropTests(unittest.TestCase):
    def setUp(self):
        from tachie_motion.web.picker_app import app
        self.client = TestClient(app, base_url="http://127.0.0.1:8766",
                                 client=("127.0.0.1", 50000))
        self.headers = {"Origin": "http://127.0.0.1:8765", "X-Tachie-Picker": "1"}
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)

    def make(self, name):
        path = self.folder / name
        path.write_bytes(b"fixture")
        info = path.stat()
        return path, {"name": path.name, "size": info.st_size,
                      "modified": info.st_mtime_ns // 1_000_000}

    def test_metadata_must_match_every_path_and_preserve_drop_order(self):
        one, a = self.make("e\u0301 voice.wav")
        two, b = self.make("次.WAV")
        a["name"] = "é voice.wav"
        with patch("tachie_motion.web.finder_drop.drag_paths", return_value=[str(one), str(two)]):
            result = self.client.post("/drop", headers=self.headers,
                                      json={"kind": "wav", "files": [b, a]})
            self.assertEqual(result.json()["paths"], [str(two), str(one)])
            for files in ([a], [a, a], [a, dict(b, size=1)], [a, dict(b, modified=0)]):
                result = self.client.post("/drop", headers=self.headers,
                                          json={"kind": "wav", "files": files})
                self.assertEqual(result.status_code, 400)
                self.assertNotIn(str(self.folder), result.text)

    def test_single_psd_and_local_picker_boundary(self):
        path, file = self.make("表情.psd")
        data = {"kind": "psd", "files": [file]}
        with patch("tachie_motion.web.finder_drop.drag_paths", return_value=[str(path)]) as read:
            for headers in ({"Origin": self.headers["Origin"]},
                            dict(self.headers, Origin="https://example.org")):
                self.assertEqual(self.client.post("/drop", headers=headers, json=data).status_code, 403)
            for files in ([], [file] * 257):
                self.assertEqual(self.client.post("/drop", headers=self.headers,
                    json=dict(data, files=files)).status_code, 422)
            self.assertEqual(self.client.post("/drop", headers=self.headers,
                json=dict(data, files=[file, file])).status_code, 400)
            read.assert_not_called()
            self.assertEqual(self.client.post("/drop", headers=self.headers,
                json=data).json()["path"], str(path))
            self.assertEqual(self.client.post("/drop", headers=self.headers,
                json=dict(data, kind="wav")).status_code, 400)

    @unittest.skipUnless(sys.platform == "darwin", "AppKit is macOS only")
    def test_mac_file_urls_on_isolated_pasteboard(self):
        import json
        from tachie_motion.web import finder_drop
        one, a = self.make("音 #1.wav")
        two, b = self.make("e\u0301 %.wav")
        # Use a private board, never the user's clipboard or active drag.
        script = """ObjC.import('AppKit')
const board = $.NSPasteboard.pasteboardWithUniqueName
const urls = $.NSMutableArray.alloc.init
for (const path of PATHS) urls.addObject($.NSURL.fileURLWithPath(path))
board.writeObjects(urls)
ObjC.unwrap(board.name)""".replace("PATHS", json.dumps([str(one), str(two)]))

        def run(code):
            return subprocess.check_output(
                ["/usr/bin/osascript", "-l", "JavaScript", "-e", code], text=True, timeout=5,
            ).strip()

        name = run(script)
        self.assertTrue(name)
        try:
            source = finder_drop._READ_PATHS.replace("$.NSPasteboardNameDrag", json.dumps(name))
            self.assertNotIn("NSPasteboardNameDrag", source)
            with patch.object(finder_drop, "_READ_PATHS", source):
                response = self.client.post("/drop", headers=self.headers,
                    json={"kind": "wav", "files": [b, a]})
                self.assertEqual(response.json()["paths"], [str(two), str(one)])
        finally:
            run("ObjC.import('AppKit'); $.NSPasteboard.pasteboardWithName(" +
                json.dumps(name) + ").releaseGlobally")

    def test_same_name_size_and_timestamp_in_two_folders_is_ambiguous(self):
        (self.folder / "other").mkdir()
        first, item = self.make("same.wav")
        second, _ = self.make("other/same.wav")
        import os
        stamp = first.stat().st_mtime_ns
        os.utime(second, ns=(stamp, stamp))
        with patch("tachie_motion.web.finder_drop.drag_paths", return_value=[str(first), str(second)]):
            result = self.client.post("/drop", headers=self.headers,
                json={"kind": "wav", "files": [item, item]})
            self.assertEqual(result.status_code, 400)


if __name__ == "__main__":
    unittest.main()
