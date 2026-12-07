#!/usr/bin/env python3
"""The VICTORA Engine Launcher's runtime provider (launcher/victora/backend/runtimes.py).

    python -I tests/test_victora_runtimes.py

Nothing is ever run: every executable here is a small PE file written by the test (headers, an import table and the
words a runtime's help text carries, nothing else), or a copy of a Windows program renamed to look like a runtime.
Folders have spaces and non-ASCII letters in their names. Every file lives in a temp folder of its own.

Covered: the PE reader (64-bit, 32-bit, not a program, imports); a file's name decides nothing (a "leonida.exe"
without the command line, a renamed Windows program, a text file, a 32-bit build are all unsupported); the VIctory
executable adapter (settings from the .cmd beside it, the command line, the environment); missing DLLs and the Visual
C++ hint; a Leonida checkout (version, commit, build, switches the script lacks, DLSS files, no build with and without
cargo); a VIctory checkout; the status rules; remembering, switching, re-checking and forgetting runtimes through the
routes; the preflight stages; the launch plan and the runner using it; the scan of a folder; the launcher's own
places.

Real builds: set VICTORA_TEST_RUNTIMES to entries "path=>adapter:status" separated by ";" (status may be "*") and
each one is identified and checked against what it says. The launcher's own checkout is checked when it is one.
"""
from __future__ import annotations

import importlib.util
import json
import os
import shutil
import struct
import sys
import tempfile
import time
import types
import unittest
import unittest.mock

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BACKEND = os.path.join(REPO, "launcher", "victora", "backend")


def _load(name: str, path: str):
    module = sys.modules.get(name)
    if module is not None:
        return module
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


common = _load("victora_common", os.path.join(BACKEND, "common.py"))
runtimes = _load("victora_runtimes_under_test", os.path.join(BACKEND, "runtimes.py"))
runner = _load("victora_runner_under_test", os.path.join(BACKEND, "runner.py"))
core = common.load_core()
common.set_language("en")

VICTORY_WORDS = (b"pass --execute to start the title", b"--console <series-s|series-x>", b"VICTORY_CACHE_DIR")
LEONIDA_WORDS = (b"pass --execute to start the title", b"--console <series-s|series-x>", b"LEONIDA_CACHE_DIR")
MB = 1024 * 1024


def make_pe(path: str, *, x64: bool = True, imports=("KERNEL32.dll",), words=(), size: int = 0) -> str:
    """A minimal PE file: the DOS and PE headers, one section with an import table naming `imports`, then `words`."""
    machine, magic, opt_size = (0x8664, 0x20B, 240) if x64 else (0x14C, 0x10B, 224)
    lfanew = 0x80
    head = bytearray(0x400)
    head[0:2] = b"MZ"
    struct.pack_into("<I", head, 0x3C, lfanew)
    head[lfanew:lfanew + 4] = b"PE\0\0"
    struct.pack_into("<HHIIIHH", head, lfanew + 4, machine, 1, 0, 0, 0, opt_size, 0x22)
    opt = lfanew + 24
    struct.pack_into("<H", head, opt, magic)
    struct.pack_into("<H", head, opt + 68, 3)
    section = bytearray(0x400)
    cursor = 20 * (len(imports) + 1)
    for i, name in enumerate(imports):
        struct.pack_into("<I", section, 20 * i + 12, 0x1000 + cursor)
        raw = name.encode("ascii") + b"\0"
        section[cursor:cursor + len(raw)] = raw
        cursor += len(raw)
    if x64:
        struct.pack_into("<II", head, opt + 112 + 8, 0x1000, 20 * (len(imports) + 1))
    table = opt + opt_size
    head[table:table + 8] = b".rdata\0\0"
    struct.pack_into("<IIII", head, table + 8, 0x400, 0x1000, 0x400, 0x400)
    body = bytes(head) + bytes(section) + b"\0" + b"\0".join(words) + b"\0"
    if size > len(body):
        body += b"\0" * (size - len(body))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(body)
    return path


def write(path: str, text: str) -> str:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\r\n") as f:
        f.write(text)
    return path


def leonida_checkout(root: str, *, params=("Game", "Data", "SeriesS", "SeriesX", "Dlss", "NoDlss"),
                     build: str | None = "release", words=LEONIDA_WORDS, dlss: bool = False) -> str:
    lines = []
    for name in params:
        kind = "[switch]" if name.startswith(("Series", "No")) else "[string]"
        lines.append(f"    {kind}${name}")
    write(os.path.join(root, "scripts", "play-d3d12.ps1"),
          "# a launch script stand-in\nparam(\n" + ",\n".join(lines) + "\n)\nWrite-Host \"nothing\"\n")
    write(os.path.join(root, "d3d12", "Cargo.toml"), '[workspace.package]\nversion = "0.3.1"\nedition = "2021"\n')
    os.makedirs(os.path.join(root, ".git", "refs", "heads"), exist_ok=True)
    write(os.path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n")
    write(os.path.join(root, ".git", "refs", "heads", "main"), "abcdef0123456789abcdef0123456789abcdef01\n")
    if build:
        exe = make_pe(os.path.join(root, "d3d12", "target", build, "leonida.exe"), words=words)
        write(os.path.join(os.path.dirname(exe), "built-with.txt"), "rustc 1.90.0\n")
    if dlss:
        make_pe(os.path.join(root, "d3d12", "nvidia-sdk", "DLSS", "lib", "Windows_x86_64", "rel", "nvngx_dlss.dll"))
    return root


def victory_package(folder: str, name: str = "victory-test build.exe", cmd: bool = True, **kw) -> str:
    exe = make_pe(os.path.join(folder, name), words=VICTORY_WORDS, **kw)
    if cmd:
        write(os.path.join(folder, "Play-VIctory.cmd"),
              "@echo off\n"
              'set "VICTORY_GAME_DIR=%~dp0game"\n'
              'set "VICTORY_DLSS=quality"\n'
              'set "VICTORY_CACHE_DIR=%VICTORA_TEST_BASE%\\cache"\n'
              f'"%~dp0{name}" run "%VICTORY_GAME_DIR%\\game_scarlett_master.exe" --console series-s --execute\n')
    return exe


def fake_config(console: str = "series-s", command=None):
    def play_command(ctx, prepare_only=False):
        words = command or ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
                            os.path.join(ctx.repo, "scripts", "play-d3d12.ps1"), "-Game", ctx.game_dir(), "-SeriesS"]
        return list(words) + (["-PrepareOnly"] if prepare_only else [])
    return types.SimpleNamespace(play_command=play_command, describe=lambda ctx: {"console": console},
                                 options=lambda ctx: {"profile": "performance"})


class Case(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="victora runtimes Тест ")
        self.app = os.path.join(self.tmp, "Victoria Engine приложение")
        os.makedirs(self.app)
        self.ctx = common.Context(repo=self.app, settings_dir=os.path.join(self.tmp, "settings"), can_run=False,
                                  core=core)
        self.ctx.modules["config"] = fake_config()
        self.game = os.path.join(self.tmp, "Игра GTA", "Xbox copy")
        make_pe(os.path.join(self.game, runtimes.GAME_EXE))
        self.ctx.update_settings(game_dir=self.game)
        self.routes = runtimes.routes(self.ctx)

    def tearDown(self):
        for _ in range(40):     # a file just written can be held a moment by a scanner on Windows
            shutil.rmtree(self.tmp, ignore_errors=True)
            if not os.path.exists(self.tmp):
                break
            time.sleep(0.05)

    def post(self, action: str, body: dict | None = None):
        return self.routes[("POST", "/api/runtimes/" + action)](body or {})

    def get(self, action: str, query: dict | None = None):
        return self.routes[("GET", "/api/runtimes/" + action)](query or {})

    def problems_text(self, record: dict) -> str:
        return " ".join(f"{p['text']} {p.get('fix') or ''}" for p in record.get("problems") or [])


class ReadingFiles(Case):
    def test_the_pe_reader(self):
        exe = make_pe(os.path.join(self.tmp, "a.exe"), imports=("KERNEL32.dll", "vcruntime140.dll"))
        info = runtimes.pe_info(exe)
        self.assertTrue(info["ok"] and info["x64"])
        self.assertEqual(info["imports"], ["KERNEL32.dll", "vcruntime140.dll"])
        info = runtimes.pe_info(make_pe(os.path.join(self.tmp, "b.exe"), x64=False))
        self.assertTrue(info["ok"])
        self.assertFalse(info["x64"])
        info = runtimes.pe_info(write(os.path.join(self.tmp, "c.exe"), "echo not a program"))
        self.assertFalse(info["ok"])
        self.assertIn("MZ", info["why"])

    def test_markers_and_hash(self):
        exe = make_pe(os.path.join(self.tmp, "a.exe"), words=VICTORY_WORDS)
        found = runtimes.find_markers(exe, runtimes.CLI_MARKERS)
        self.assertTrue(all(found.values()))
        sha = runtimes.sha256_of(exe)
        self.assertEqual(len(sha), 64)
        stat = os.stat(exe)
        cached = {"size": stat.st_size, "mtime_ns": stat.st_mtime_ns, "sha256": "f" * 64}
        self.assertEqual(runtimes.sha256_of(exe, cached), "f" * 64, "an unchanged file is not read again")

    def test_script_params(self):
        script = write(os.path.join(self.tmp, "s.ps1"),
                       "<# help #>\nparam(\n  [Parameter(Mandatory)][string]$Game,\n  [switch]$SeriesS,\n"
                       "  [ValidateSet('a','b')][string]$Dlss = 'a',\n  [int]$FpsCap = $null\n)\n$x = 1\n")
        self.assertEqual(runtimes.script_params(script),
                         {"Game": "value", "SeriesS": "switch", "Dlss": "value", "FpsCap": "value"})
        self.assertEqual(runtimes.script_params(write(os.path.join(self.tmp, "n.ps1"), "Write-Host 1\n")), {})
        self.assertIsNone(runtimes.script_params(os.path.join(self.tmp, "missing.ps1")))

    def test_cmd_settings(self):
        folder = os.path.join(self.tmp, "pkg dir")
        victory_package(folder)
        write(os.path.join(folder, "other.cmd"), 'set "VICTORY_X=1"\nother.exe --execute\n')
        with unittest.mock.patch.dict(os.environ, {"VICTORA_TEST_BASE": "E:\\Base"}):
            settings, name = runtimes.cmd_settings(folder, "victory-test build.exe", "victory")
        self.assertEqual(name, "Play-VIctory.cmd")
        self.assertEqual(settings, {"VICTORY_DLSS": "quality", "VICTORY_CACHE_DIR": "E:\\Base\\cache"},
                         "the game folder is the launcher's to pass; %VAR% is expanded")
        self.assertEqual(runtimes.cmd_settings(folder, "nothing.exe", "victory"), ({}, None))

    def test_git_commit_and_version(self):
        root = leonida_checkout(os.path.join(self.tmp, "co"))
        self.assertEqual(runtimes.git_commit(root), "abcdef0")
        self.assertEqual(runtimes.cargo_version(os.path.join(root, "d3d12", "Cargo.toml")), "0.3.1")
        os.remove(os.path.join(root, ".git", "refs", "heads", "main"))
        write(os.path.join(root, ".git", "packed-refs"), "# pack-refs\n1234567890abcdef refs/heads/main\n")
        self.assertEqual(runtimes.git_commit(root), "1234567")
        self.assertIsNone(runtimes.git_commit(self.tmp))


class NamesDecideNothing(Case):
    def assert_unsupported(self, path: str, words: str):
        records = runtimes.identify(path)
        self.assertEqual(len(records), 1, path)
        self.assertEqual(records[0]["status"], "unsupported")
        self.assertIn(words, self.problems_text(records[0]))
        return records[0]

    def test_a_leonida_exe_without_the_command_line(self):
        exe = make_pe(os.path.join(self.tmp, "leonida.exe"), words=(b"LEONIDA_CACHE_DIR",))
        record = self.assert_unsupported(exe, "does not have the runtime command line")
        self.assertEqual(record["adapter"], "leonida-cli")
        self.assertIn("A file name alone says nothing", self.problems_text(record))

    def test_a_renamed_windows_program(self):
        notepad = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "notepad.exe")
        if not os.path.isfile(notepad):
            self.skipTest("no notepad.exe")
        copy = os.path.join(self.tmp, "victory.exe")
        shutil.copyfile(notepad, copy)
        self.assert_unsupported(copy, "does not have the runtime command line")

    def test_a_text_file_named_exe(self):
        self.assert_unsupported(write(os.path.join(self.tmp, "victory.exe"), "MZ? no"), "not a Windows program")

    def test_a_32_bit_build(self):
        exe = make_pe(os.path.join(self.tmp, "victory32.exe"), x64=False, words=VICTORY_WORDS)
        self.assert_unsupported(exe, "not a 64-bit")

    def test_a_build_of_another_family(self):
        exe = make_pe(os.path.join(self.tmp, "x.exe"), words=VICTORY_WORDS)
        check = runtimes.check_cli_exe(exe, "leonida")
        self.assertTrue(any("LEONIDA_* settings" in str(p["text"]) for p in check["problems"]))
        self.assertEqual(runtimes.check_cli_exe(exe)["family"], "victory")

    def test_files_that_are_not_runtimes_are_not_listed(self):
        self.assertEqual(runtimes.identify(write(os.path.join(self.tmp, "notes.txt"), "x")), [])
        self.assertEqual(runtimes.identify(os.path.join(self.tmp, "missing folder")), [])
        empty = os.path.join(self.tmp, "empty dir")
        os.makedirs(empty)
        make_pe(os.path.join(empty, "tool.exe"), size=MB + 10)      # a program, but not a runtime
        self.assertEqual(runtimes.identify(empty), [])


class VictoryExecutable(Case):
    def test_a_package_with_its_cmd(self):
        folder = os.path.join(self.tmp, "VIctory пакет 1.2")
        exe = victory_package(folder)
        with unittest.mock.patch.dict(os.environ, {"VICTORA_TEST_BASE": "E:\\Base"}):
            records = runtimes.identify(exe)
        self.assertEqual(len(records), 1)
        record = records[0]
        self.assertEqual(record["adapter"], "victory-cli")
        self.assertEqual(record["status"], "partial", self.problems_text(record))
        self.assertEqual(record["identity"]["settings_file"], "Play-VIctory.cmd")
        self.assertEqual(record["env"]["VICTORY_DLSS"], "quality")
        self.assertEqual(len(record["sha256"]), 64)
        self.assertIn("#" + record["sha256"][:8], record["label"])
        self.assertTrue(any("Play-VIctory.cmd" in str(limit) for limit in record["limits"]))

    def test_the_folder_finds_the_executable(self):
        folder = os.path.join(self.tmp, "VIctory folder")
        victory_package(folder, size=MB + 100)
        records = runtimes.identify(folder)
        self.assertEqual([r["adapter"] for r in records], ["victory-cli"])

    def test_without_a_cmd_the_defaults_are_said(self):
        exe = victory_package(os.path.join(self.tmp, "bare"), cmd=False)
        record = runtimes.identify(exe)[0]
        self.assertEqual(record["status"], "partial")
        self.assertTrue(any("built-in defaults" in str(limit) for limit in record["limits"]))

    def test_missing_dlls(self):
        folder = os.path.join(self.tmp, "deps")
        exe = victory_package(folder, imports=("KERNEL32.dll", "victora_test_missing.dll"))
        record = runtimes.identify(exe)[0]
        self.assertEqual(record["status"], "unsupported")
        self.assertIn("victora_test_missing.dll", self.problems_text(record))
        self.assertEqual(record["limits"], [], "limits matter only to a runtime that can start")
        make_pe(os.path.join(folder, "victora_test_missing.dll"))
        self.assertEqual(runtimes.inspect(record)["status"], "partial", "the DLL beside it is found")
        exe = victory_package(os.path.join(self.tmp, "vc"), imports=("KERNEL32.dll", "vcruntime999.dll"))
        self.assertIn("Visual C++ Redistributable", self.problems_text(runtimes.identify(exe)[0]))

    def test_the_launch_command(self):
        exe = victory_package(os.path.join(self.tmp, "VIctory пакет"))
        with unittest.mock.patch.dict(os.environ, {"VICTORA_TEST_BASE": "E:\\Base"}):
            runtimes.remember(self.ctx, runtimes.identify(exe), "manual", activate=True)
        self.ctx.modules["config"] = fake_config(console="series-x")
        plan = runtimes.launch_plan(self.ctx)
        self.assertEqual(plan["argv"], [exe, "run", os.path.join(self.game, runtimes.GAME_EXE), "--console",
                                        "series-x", "--execute"])
        self.assertEqual(plan["cwd"], os.path.dirname(exe))
        self.assertEqual(plan["env"]["VICTORY_CACHE_DIR"], "E:\\Base\\cache", "the package's own setting wins")
        self.assertEqual(plan["env"]["VICTORY_DLSS"], "quality")
        self.assertNotIn("VICTORY_GAME_DIR", plan["env"])
        self.assertEqual(plan["adapter"], "victory-cli")
        with self.assertRaises(common.ApiError) as caught:
            runtimes.launch_plan(self.ctx, prepare=True)
        self.assertEqual(caught.exception.details.get("stage"), "runtime")

    def test_the_runner_starts_through_the_runtime(self):
        exe = victory_package(os.path.join(self.tmp, "VIctory пакет"))
        runtimes.remember(self.ctx, runtimes.identify(exe), "manual", activate=True)
        self.ctx.modules["runtimes"] = runtimes
        hooks = runner.Hooks(core)
        hooks.spawn = lambda *a, **k: self.fail("nothing may be spawned here")
        hooks.open_process = lambda pid: None
        supervisor = runner.Supervisor(hooks)
        supervisor.attach(self.ctx)
        answer = supervisor.play({})
        self.assertTrue(answer["preview"])
        self.assertEqual(answer["would_run"][0], exe)
        self.assertEqual(answer["would_run"][-3:], ["--console", "series-s", "--execute"])


class LeonidaCheckout(Case):
    def test_identity_and_status(self):
        root = leonida_checkout(os.path.join(self.tmp, "Leonida пакет"))
        records = runtimes.identify(root)
        self.assertEqual(len(records), 1)
        record = records[0]
        self.assertEqual(record["adapter"], "leonida-script")
        self.assertEqual((record["version"], record["build"], record["identity"]["commit"]),
                         ("0.3.1", "release", "abcdef0"))
        self.assertEqual(record["identity"]["builds"]["release"]["built_with"], "rustc 1.90.0")
        self.assertEqual(record["status"], "partial", self.problems_text(record))
        limits = " ".join(str(limit) for limit in record["limits"])
        self.assertIn("-Sharpen", limits, "the switches this script lacks are named")
        self.assertIn("DLSS", limits)
        exe = os.path.join(root, "d3d12", "target", "release", "leonida.exe")
        self.assertEqual(runtimes.identify(exe)[0]["adapter"], "leonida-script",
                         "an executable inside a checkout is that checkout's runtime")

    def test_a_full_package_is_supported(self):
        root = leonida_checkout(os.path.join(self.tmp, "full"), params=runtimes.LeonidaScript.LAUNCHER_SWITCHES,
                                dlss=True)
        record = runtimes.identify(root)[0]
        self.assertEqual(record["status"], "supported", (self.problems_text(record), record["limits"]))

    def test_a_script_of_another_project(self):
        root = leonida_checkout(os.path.join(self.tmp, "other"), params=("Exe", "Console"))
        record = runtimes.identify(root)[0]
        self.assertEqual(record["status"], "unsupported")
        self.assertIn("-Game", self.problems_text(record))

    def test_a_build_without_the_command_line(self):
        root = leonida_checkout(os.path.join(self.tmp, "bad build"), words=(b"LEONIDA_X",))
        record = runtimes.identify(root)[0]
        self.assertEqual(record["status"], "unsupported")
        self.assertIn("command line", self.problems_text(record))

    def test_no_build(self):
        root = leonida_checkout(os.path.join(self.tmp, "src only"), build=None)
        real = shutil.which
        with unittest.mock.patch.object(runtimes.shutil, "which", lambda n: None if n == "cargo" else real(n)):
            record = runtimes.identify(root)[0]
        self.assertEqual(record["status"], "unsupported")
        self.assertIn("no leonida.exe build", self.problems_text(record))
        with unittest.mock.patch.object(runtimes.shutil, "which", lambda n: "C:\\cargo.exe" if n == "cargo" else real(n)):
            record = runtimes.identify(root)[0]
        self.assertEqual(record["status"], "partial")
        self.assertTrue(any("builds leonida.exe with cargo" in str(limit) for limit in record["limits"]))

    def test_switches_the_script_lacks_are_left_out(self):
        root = leonida_checkout(os.path.join(self.tmp, "old script"), params=("Game", "SeriesS", "SeriesX", "Data"))
        runtimes.remember(self.ctx, runtimes.identify(root), "manual", activate=True)
        script = os.path.join(root, "scripts", "play-d3d12.ps1")
        self.ctx.modules["config"] = fake_config(command=[
            "powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-Game", self.game, "-SeriesS",
            "-Sharpen", "0.4", "-NewThing", "-Data", "D:\\data dir"])
        plan = runtimes.launch_plan(self.ctx)
        self.assertEqual(plan["dropped"], ["-Sharpen", "-NewThing"])
        self.assertEqual(plan["argv"][plan["argv"].index("-File"):],
                         ["-File", script, "-Game", self.game, "-SeriesS", "-Data", "D:\\data dir"])
        self.assertTrue(os.path.isabs(plan["argv"][0]), "PowerShell by its full path, not looked up on PATH")
        self.assertEqual(plan["cwd"], root)
        self.assertEqual(self.ctx.repo, root, "the launcher points at the active checkout")


class VictoryCheckout(Case):
    def test_checkout(self):
        root = os.path.join(self.tmp, "VIctory src")
        write(os.path.join(root, "scripts", "play.ps1"), "param([string]$Exe, [string]$Console, [string]$Build)\n")
        write(os.path.join(root, "Cargo.toml"), '[workspace.package]\nversion = "0.9.0"\n')
        os.makedirs(os.path.join(root, "apps", "victory"))
        record = runtimes.identify(root)[0]
        self.assertEqual(record["adapter"], "victory-script")
        self.assertEqual(record["status"], "unsupported")
        self.assertIn("no build", self.problems_text(record))
        make_pe(os.path.join(root, "target", "diag", "victory.exe"), words=VICTORY_WORDS)
        with unittest.mock.patch.object(runtimes, "pwsh_exe", lambda: "C:\\pwsh.exe"):
            record = runtimes.identify(root)[0]
        self.assertEqual((record["status"], record["build"], record["version"]), ("partial", "diag", "0.9.0"))
        with unittest.mock.patch.object(runtimes, "pwsh_exe", lambda: None):
            record = runtimes.identify(root)[0]
        self.assertEqual(record["status"], "unsupported")
        self.assertIn("PowerShell 7", self.problems_text(record))


class Registry(Case):
    def test_remember_switch_recheck_forget(self):
        first = victory_package(os.path.join(self.tmp, "one"))
        second = leonida_checkout(os.path.join(self.tmp, "two"))
        bad = make_pe(os.path.join(self.tmp, "three", "leonida.exe"))
        self.assertIsNone(self.get("list")["active"])
        added = runtimes._add_path(self.ctx, first, "manual")
        self.assertEqual(len(added["added"]), 1)
        self.assertEqual(added["active"], added["added"][0], "the first usable runtime becomes the active one")
        runtimes._add_path(self.ctx, second, "manual")
        runtimes._add_path(self.ctx, bad, "manual")
        listing = self.get("list")
        self.assertEqual(len(listing["runtimes"]), 3)
        by_path = {r["path"]: r for r in listing["runtimes"]}
        self.assertEqual(listing["active"], by_path[first]["id"], "adding more does not switch")
        self.assertEqual(listing["runtimes"][0]["path"], first, "the active one is listed first")
        self.assertEqual({r["status_text"] for r in listing["runtimes"]},
                         {"Partially supported", "Unsupported"})

        answer = self.post("activate", {"id": by_path[second]["id"]})
        self.assertEqual(answer["active"], by_path[second]["id"])
        self.assertEqual(self.ctx.repo, second)
        with self.assertRaises(common.ApiError) as caught:
            self.post("activate", {"id": by_path[bad]["id"]})
        self.assertEqual(caught.exception.status, 409)
        self.assertEqual(self.get("list")["active"], by_path[second]["id"], "an unsupported one is never active")

        # Stored to disk and read back by a launcher started again.
        again = common.Context(repo=self.app, settings_dir=self.ctx.settings_dir, can_run=False, core=core)
        self.assertEqual(runtimes.load(again)["active"], by_path[second]["id"])

        shutil.rmtree(second)
        answer = self.post("recheck", {})
        self.assertEqual({r["path"]: r["status"] for r in answer["runtimes"]}[second], "unsupported")
        self.assertEqual(self.ctx.repo, self.app, "a gone checkout is not where the launcher looks")

        answer = self.post("forget", {"id": by_path[second]["id"]})
        self.assertEqual(answer["active"], by_path[first]["id"], "forgetting the active one picks another usable one")
        self.assertEqual(len(answer["runtimes"]), 2)
        with self.assertRaises(common.ApiError):
            self.post("forget", {"id": "nope"})

    def test_texts_follow_the_language(self):
        exe = victory_package(os.path.join(self.tmp, "lang"), cmd=False)
        runtimes._add_path(self.ctx, exe, "manual")
        english = self.get("list")["runtimes"][0]
        try:
            common.set_language("ru")
            catalog = common._i18n._catalogs["ru"]
            russian = common.localize(self.get("list"))["runtimes"][0]      # as the server sends it
        finally:
            common.set_language("en")
        self.assertEqual(russian["status_text"], catalog["Partially supported"])
        self.assertEqual(russian["limits"][-1], catalog[str(english["limits"][-1])],
                         "a runtime checked in English is said in Russian once the language changes")
        self.assertEqual(russian["sha256"], english["sha256"])
        self.assertEqual(self.get("list")["runtimes"][0]["limits"], english["limits"])

    def test_a_folder_without_a_runtime_is_said(self):
        empty = os.path.join(self.tmp, "nothing here")
        os.makedirs(empty)
        with self.assertRaises(common.ApiError) as caught:
            runtimes._add_path(self.ctx, empty, "manual")
        self.assertEqual(caught.exception.status, 404)

    def test_the_dialog_cancelled(self):
        self.ctx.pick_folder = lambda *a, **k: None
        self.assertTrue(self.post("add", {"kind": "folder"})["cancelled"])
        picked = os.path.join(self.tmp, "picked folder")
        victory_package(picked, size=MB + 100)
        self.ctx.pick_folder = lambda *a, **k: picked
        self.assertEqual(len(self.post("add", {"kind": "folder"})["added"]), 1)
        self.ctx.pick_file = lambda *a, **k: ""
        self.assertTrue(self.post("add", {"kind": "file"})["cancelled"])

    def test_the_launcher_s_own_places(self):
        bundled = os.path.join(self.app, "runtime", "VIctory 1.0")
        victory_package(bundled, size=MB + 100)
        runtimes.start(self.ctx)
        listing = self.get("list")
        self.assertEqual(len(listing["runtimes"]), 1)
        self.assertEqual(listing["runtimes"][0]["source"], "bundled")
        self.assertTrue(listing["runtimes"][0]["active"])

    def test_a_runtime_given_at_start(self):
        exe = victory_package(os.path.join(self.tmp, "given"))
        self.ctx.runtime_argument = exe
        runtimes.start(self.ctx)
        listing = self.get("list")
        self.assertEqual(listing["runtimes"][0]["source"], "argument")
        self.assertTrue(listing["runtimes"][0]["active"])

    def test_a_broken_registry_file_is_an_empty_one(self):
        os.makedirs(self.ctx.settings_dir, exist_ok=True)
        with open(os.path.join(self.ctx.settings_dir, "runtimes.json"), "w", encoding="utf-8") as f:
            f.write("{ broken")
        self.assertEqual(self.get("list")["runtimes"], [])
        with open(os.path.join(self.ctx.settings_dir, "runtimes.json"), "w", encoding="utf-8") as f:
            json.dump({"runtimes": [1, 2]}, f)
        self.assertEqual(self.get("list")["runtimes"], [])


class Diagnostics(Case):
    def test_the_report_names_the_runtime_but_not_its_folder(self):
        maintenance = _load("victora_maintenance_under_test", os.path.join(BACKEND, "maintenance.py"))
        folder = os.path.join(self.tmp, "Private Name Folder", "VIctory пакет")
        exe = victory_package(folder)
        runtimes.remember(self.ctx, runtimes.identify(exe), "manual", activate=True)
        self.ctx.modules["runtimes"] = runtimes
        text = maintenance.diagnostics_report(self.ctx, home="C:\\Users\\Nobody", facts={})
        self.assertIn("Active runtime: VIctory (executable); Partially supported", text)
        self.assertIn("Runtimes known: 1 (supported 0, partially 1, unsupported 0)", text)
        self.assertIn(runtimes.sha256_of(exe)[:16], text)
        self.assertNotIn("Private Name Folder", text)
        self.assertNotIn(self.tmp, text)
        del self.ctx.modules["runtimes"]
        self.assertNotIn("Active runtime", maintenance.diagnostics_report(self.ctx, home="C:\\Users\\Nobody", facts={}))


class Preflight(Case):
    def stages(self, prepare: bool = False) -> list:
        return [(p["stage"], str(p["text"])) for p in runtimes.preflight(self.ctx, prepare)]

    def test_stages(self):
        self.assertEqual(self.stages()[0][0], "runtime")
        self.assertIn("No runtime is selected", self.stages()[0][1])
        exe = victory_package(os.path.join(self.tmp, "pkg"))
        runtimes.remember(self.ctx, runtimes.identify(exe), "manual", activate=True)
        self.assertEqual(self.stages(), [])
        self.assertEqual([s for s, _ in self.stages(prepare=True)], ["runtime"])

        self.ctx.update_settings(game_dir="")
        self.assertEqual([s for s, _ in self.stages()], ["game"])
        self.ctx.update_settings(game_dir=os.path.join(self.tmp, "gone"))
        self.assertIn("does not exist", self.stages()[0][1])
        other = os.path.join(self.tmp, "other game")
        os.makedirs(other)
        self.ctx.update_settings(game_dir=other)
        self.assertIn("has no", self.stages()[0][1])
        make_pe(os.path.join(other, runtimes.GAME_EXE), x64=False)
        self.assertIn("not a 64-bit", self.stages()[0][1])
        self.ctx.update_settings(game_dir=self.game)

        os.remove(exe)
        problems = runtimes.preflight(self.ctx)
        self.assertEqual(problems[0]["stage"], "runtime")
        self.assertIn("gone", str(problems[0]["text"]))
        with self.assertRaises(common.ApiError) as caught:
            runtimes.launch_plan(self.ctx)
        self.assertEqual(caught.exception.status, 409)
        self.assertIn("What to do", str(caught.exception))
        self.assertEqual(self.get("preflight")["problems"][0]["stage"], "runtime")


class Scanning(Case):
    def test_scan_a_folder(self):
        base = os.path.join(self.tmp, "Мои игры")
        victory_package(os.path.join(base, "VIctory build 2"), size=MB + 100)
        victory_package(os.path.join(base, "deep", "a", "b", "fork"), name="mybuild.exe", size=MB + 100)
        leonida_checkout(os.path.join(base, "leonida src"))
        make_pe(os.path.join(base, "decoy", "victory.exe"), size=MB + 100)          # the right name, no runtime
        victory_package(os.path.join(base, "node_modules", "victory"), size=MB + 100)   # skipped folder
        result = runtimes.scan([base], drives=False, seconds=30)
        adapters = sorted(r["adapter"] for r in result["found"])
        self.assertEqual(adapters, ["leonida-script", "victory-cli", "victory-cli"])
        self.assertFalse(any("decoy" in r["path"] or "node_modules" in r["path"] for r in result["found"]))
        self.assertEqual(result["stopped"], "")
        self.assertGreater(result["looked"], 4)

    def test_scan_stops_in_time(self):
        base = os.path.join(self.tmp, "many")
        for i in range(5):
            os.makedirs(os.path.join(base, f"d{i}"))
        result = runtimes.scan([base], drives=False, seconds=-1)
        self.assertEqual(result["stopped"], "time")

    def test_the_scan_route_in_preview(self):
        answer = self.post("scan", {"where": "drives"})
        self.assertTrue(answer["preview"], "with can_run False nothing is looked for")

    def test_drive_roots(self):
        roots = runtimes.drive_roots()
        self.assertTrue(roots)
        if common.WINDOWS:
            self.assertTrue(all(len(r) == 3 and r.endswith(":\\") for r in roots))


class Ids(unittest.TestCase):
    def test_ids_ignore_case_on_windows(self):
        a = runtimes.runtime_id("victory-cli", r"C:\Games\X\victory.exe")
        self.assertEqual(len(a), 12)
        if common.WINDOWS:
            self.assertEqual(a, runtimes.runtime_id("victory-cli", r"c:\games\x\VICTORY.EXE"))
        self.assertNotEqual(a, runtimes.runtime_id("leonida-cli", r"C:\Games\X\victory.exe"))

    def test_status_rules(self):
        self.assertEqual(runtimes._status({"adapter": "victory-cli", "problems": [], "limits": []}), "supported")
        self.assertEqual(runtimes._status({"adapter": "victory-cli", "problems": [], "limits": ["x"]}), "partial")
        self.assertEqual(runtimes._status({"adapter": "victory-cli", "problems": [{}], "limits": []}), "unsupported")
        self.assertEqual(runtimes._status({"adapter": "made-up", "problems": [], "limits": []}), "unsupported")
        self.assertEqual(runtimes.inspect({"adapter": "made-up", "path": "C:\\x"})["status"], "unsupported")


def _real_entries() -> list[tuple[str, str, str]]:
    out = []
    for item in os.environ.get("VICTORA_TEST_RUNTIMES", "").split(";"):
        if "=>" not in item:
            continue
        path, expect = item.split("=>", 1)
        adapter, _, status = expect.partition(":")
        out.append((path.strip(), adapter.strip(), status.strip() or "*"))
    return out


class RealBuilds(unittest.TestCase):
    """Runtime builds of this PC, named by VICTORA_TEST_RUNTIMES; only read, never run."""

    def test_named_builds(self):
        entries = _real_entries()
        if not entries:
            self.skipTest("VICTORA_TEST_RUNTIMES is not set")
        for path, adapter, status in entries:
            with self.subTest(path=os.path.basename(path.rstrip("\\/"))):
                if not os.path.exists(path):
                    self.skipTest("not on this PC")
                records = runtimes.identify(path)
                self.assertTrue(records, "found")
                record = records[0]
                self.assertEqual(record["adapter"], adapter)
                if status != "*":
                    self.assertEqual(record["status"], status,
                                     " ".join(str(p["text"]) for p in record.get("problems") or []))
                self.assertIn(record["status"], runtimes.STATUSES)
                self.assertTrue(record["label"])
                if record["status"] != "unsupported":
                    self.assertTrue(record.get("sha256"), "a build that can start is identified by its hash")

    def test_the_launchers_own_checkout(self):
        if not os.path.isfile(os.path.join(REPO, "scripts", "play-d3d12.ps1")):
            self.skipTest("this launcher is not in a Leonida checkout")
        record = runtimes.identify(REPO)[0]
        self.assertEqual(record["adapter"], "leonida-script")
        self.assertIn(record["status"], runtimes.STATUSES)
        self.assertTrue(record["version"])


if __name__ == "__main__":
    unittest.main(verbosity=1)
