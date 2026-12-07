"""VICTORA Engine Launcher backend: the runtimes the game can be started with (the runtime provider).

The launcher ships no runtime of its own. It knows several runtime architectures, each through an adapter that finds
it, identifies its build, checks it and builds its launch command:

    leonida-script   a Leonida checkout or package: scripts\\play-d3d12.ps1 and d3d12\\target\\<build>\\leonida.exe.
                     Every launcher setting reaches it (the Graphics page's switches, shader preparation, live
                     status). Switches an older or newer script does not take are left out and named.
    victory-script   a VIctory checkout: scripts\\play.ps1 (PowerShell 7) and target\\<build>\\victory.exe. Started
                     with -Exe and -Console; the script picks its own settings.
    victory-cli      one VIctory-family executable (e.g. a release or fork build): "<exe> run <game exe> --console
                     <series-s|series-x> --execute", with the VICTORY_* settings of the Play-VIctory.cmd beside it.
    leonida-cli      a Leonida executable on its own, without its launch script: the same command line, LEONIDA_*
                     settings for the cache and saves only.

A file's name decides nothing: an executable is accepted only when it is a 64-bit Windows program that carries the
command line of the VIctory family ("run", "--execute", the console names) and the settings of its family, and when
every DLL it imports can be found. Nothing found is ever run while it is identified: the files are only read.

Each runtime gets a status: "supported" (the launcher's settings all reach it), "partial" (it starts the game, but
some of the launcher's features do not apply: they are listed) or "unsupported" (it cannot start the game: the
reasons and what to do are listed). Runtimes are remembered (runtimes.json in the launcher's settings folder) with
their identity (size, time, SHA-256, version), one of them active; the user switches between them at any time.

Where runtimes are looked for: a folder or file the user picks; a scan the user starts (folders the user names, or
the drives: their roots and, a few levels down, folders whose names say gta, leonida, victory, victora, recomp or
runtime); the "runtime" folder beside the launcher (a package may bring one); and the checkout the launcher itself
sits in. Nothing is looked for without the user asking, except those last two places, which are the launcher's own.
"""
from __future__ import annotations

import ctypes
import hashlib
import importlib.util
import mmap
import os
import re
import shutil
import string
import struct
import sys
import threading
import time
import traceback


def _common():
    """backend/common.py under the one name every module shares (`python -I` leaves this folder off sys.path)."""
    module = sys.modules.get("victora_common")
    if module is None:
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "common.py")
        spec = importlib.util.spec_from_file_location("victora_common", path)
        module = importlib.util.module_from_spec(spec)
        sys.modules["victora_common"] = module
        try:
            spec.loader.exec_module(module)
        except BaseException:
            sys.modules.pop("victora_common", None)
            raise
    return module


common = _common()
ApiError = common.ApiError
Msg, tr, pl = common.Msg, common.tr, common.pl

FILE = "runtimes"                 # <settings folder>\runtimes.json
FORMAT = 1
CHECKS = 2                        # the version of the checks and their texts: a runtime checked by older ones is checked again
STATUSES = ("supported", "partial", "unsupported")
STATUS_NAMES = {"supported": Msg('Supported'), "partial": Msg('Partially supported'),
                "unsupported": Msg('Unsupported')}
GAME_EXE = "game_scarlett_master.exe"
CONSOLES = ("series-s", "series-x")

# What a VIctory-family executable carries when it has the command line the launcher passes (read in the files, never
# by running them): the "run" subcommand's help, the --execute switch and the console names.
CLI_MARKERS = (b"pass --execute to start the title", b"--execute", b"series-s", b"series-x")
FAMILY_MARKERS = {"victory": b"VICTORY_", "leonida": b"LEONIDA_"}
RUNTIME_WORDS = ("gta", "leonida", "victory", "victora", "recomp", "runtime", "vice")
SKIP_DIRS = {"windows", "$recycle.bin", "system volume information", "programdata", "node_modules", ".git",
             "__pycache__", "deps", "incremental", "build", ".fingerprint", "appdata", "recovery", "perflogs",
             "windowsapps", "msocache", "config.msi"}
MAX_EXE_MB = 400                  # a runtime is tens of MB; a larger file is not read for markers
SCAN_SECONDS = 45.0
SCAN_DIRS = 60000
SCAN_DEPTH_DRIVE = 3
SCAN_DEPTH_FOLDER = 5

_lock = threading.RLock()


# ---------------------------------------------------------------- reading executables (never running them)

def pe_info(path: str) -> dict:
    """What the PE header of `path` says: {ok, machine, x64, subsystem, imports, why}. Reads the headers and the
    import table only."""
    info = {"ok": False, "machine": None, "x64": False, "subsystem": None, "imports": [], "why": ""}
    try:
        with open(path, "rb") as f:
            head = f.read(4096)
            if head[:2] != b"MZ" or len(head) < 0x40:
                info["why"] = "not a Windows program (no MZ header)"
                return info
            pe = struct.unpack_from("<I", head, 0x3C)[0]
            if pe + 24 > len(head):
                f.seek(0)
                head = f.read(pe + 4096)
            if head[pe:pe + 4] != b"PE\0\0":
                info["why"] = "not a Windows program (no PE header)"
                return info
            machine, sections, _, _, _, opt_size, _ = struct.unpack_from("<HHIIIHH", head, pe + 4)
            opt = pe + 24
            magic = struct.unpack_from("<H", head, opt)[0]
            info["machine"] = machine
            info["x64"] = machine == 0x8664 and magic == 0x20B
            info["subsystem"] = struct.unpack_from("<H", head, opt + 68)[0]
            info["ok"] = True
            if magic != 0x20B:
                info["why"] = "a 32-bit program"
                return info
            dirs = opt + 112
            import_rva, _import_size = struct.unpack_from("<II", head, dirs + 8)
            table = opt + opt_size
            spans = []
            for i in range(sections):
                at = table + 40 * i
                if at + 40 > len(head):
                    break
                vsize, vaddr, rsize, raw = struct.unpack_from("<IIII", head, at + 8)
                spans.append((vaddr, max(vsize, rsize), raw))

            def offset(rva: int) -> int | None:
                for vaddr, size, raw in spans:
                    if vaddr <= rva < vaddr + size:
                        return raw + (rva - vaddr)
                return None

            at = offset(import_rva) if import_rva else None
            names = []
            while at is not None and len(names) < 256:
                f.seek(at)
                entry = f.read(20)
                if len(entry) < 20:
                    break
                name_rva = struct.unpack_from("<I", entry, 12)[0]
                if name_rva == 0:
                    break
                where = offset(name_rva)
                if where is None:
                    break
                f.seek(where)
                raw_name = f.read(260).split(b"\0", 1)[0]
                names.append(raw_name.decode("ascii", "replace"))
                at += 20
            info["imports"] = names
    except (OSError, struct.error) as err:
        info["ok"] = False
        info["why"] = f"cannot be read ({err.__class__.__name__})"
    return info


def find_markers(path: str, markers) -> dict:
    """{marker: found} for byte strings in the file (memory-mapped, read only)."""
    found = {marker: False for marker in markers}
    try:
        size = os.path.getsize(path)
        if size == 0 or size > MAX_EXE_MB * 1024 * 1024:
            return found
        with open(path, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as mm:
            for marker in markers:
                found[marker] = mm.find(marker) >= 0
    except (OSError, ValueError):
        pass
    return found


def file_version(path: str) -> str | None:
    """The FileVersion of the executable's version resource ("1.2.3.4"), None when it has none."""
    if not common.WINDOWS:
        return None
    try:
        version = ctypes.WinDLL("version")
        size = version.GetFileVersionInfoSizeW(path, None)
        if not size:
            return None
        buffer = ctypes.create_string_buffer(size)
        if not version.GetFileVersionInfoW(path, 0, size, buffer):
            return None
        pointer = ctypes.c_void_p()
        length = ctypes.c_uint()
        if not version.VerQueryValueW(buffer, "\\", ctypes.byref(pointer), ctypes.byref(length)) or length.value < 52:
            return None
        fixed = ctypes.string_at(pointer.value, 52)
        ms, ls = struct.unpack_from("<II", fixed, 8)
        parts = (ms >> 16, ms & 0xFFFF, ls >> 16, ls & 0xFFFF)
        return ".".join(str(p) for p in parts) if any(parts) else None
    except (OSError, AttributeError, ValueError):
        return None


def sha256_of(path: str, cache: dict | None = None) -> str | None:
    """The file's SHA-256 (hex). `cache` ({size, mtime_ns, sha256} of an earlier look) spares reading it again."""
    try:
        stat = os.stat(path)
    except OSError:
        return None
    if cache and cache.get("size") == stat.st_size and cache.get("mtime_ns") == stat.st_mtime_ns and cache.get("sha256"):
        return cache["sha256"]
    digest = hashlib.sha256()
    try:
        with open(path, "rb") as f:
            for block in iter(lambda: f.read(1 << 20), b""):
                digest.update(block)
    except OSError:
        return None
    return digest.hexdigest()


def system_dirs() -> list[str]:
    root = os.environ.get("SystemRoot") or os.environ.get("windir") or "C:\\Windows"
    return [os.path.join(root, "System32"), root]


def missing_dlls(exe: str, imports: list[str]) -> list[str]:
    """The DLLs the executable imports that are neither beside it nor in Windows (API sets are Windows' own)."""
    here = os.path.dirname(exe)
    places = [here] + system_dirs()
    missing = []
    for name in imports:
        low = name.lower()
        if low.startswith(("api-ms-win-", "ext-ms-")):
            continue
        if not any(os.path.isfile(os.path.join(place, name)) for place in places):
            missing.append(name)
    return missing


def powershell_exe() -> str | None:
    """Windows PowerShell 5.1 (part of Windows): its full path, never a name looked up on PATH."""
    for folder in system_dirs()[:1]:
        path = os.path.join(folder, "WindowsPowerShell", "v1.0", "powershell.exe")
        if os.path.isfile(path):
            return path
    return shutil.which("powershell.exe")


def pwsh_exe() -> str | None:
    """PowerShell 7 (a separate install), which VIctory's scripts ask for."""
    found = shutil.which("pwsh.exe") or shutil.which("pwsh")
    if found:
        return found
    for base in (os.environ.get("ProgramFiles"), os.environ.get("ProgramW6432"), "C:\\Program Files"):
        if base:
            path = os.path.join(base, "PowerShell", "7", "pwsh.exe")
            if os.path.isfile(path):
                return path
    return None


def git_commit(root: str) -> str | None:
    """The short commit of a checkout, read from its .git folder (no git needed)."""
    git = os.path.join(root, ".git")
    try:
        if os.path.isfile(git):
            with open(git, encoding="utf-8") as f:
                line = f.read(1024).strip()
            if line.startswith("gitdir:"):
                git = os.path.normpath(os.path.join(root, line[7:].strip()))
        with open(os.path.join(git, "HEAD"), encoding="utf-8") as f:
            head = f.read(256).strip()
        if not head.startswith("ref:"):
            return head[:7] or None
        ref = head[4:].strip()
        common_dir = git
        commondir = os.path.join(git, "commondir")
        if os.path.isfile(commondir):
            with open(commondir, encoding="utf-8") as f:
                common_dir = os.path.normpath(os.path.join(git, f.read(512).strip()))
        for base in (git, common_dir):
            path = os.path.join(base, *ref.split("/"))
            if os.path.isfile(path):
                with open(path, encoding="utf-8") as f:
                    return f.read(64).strip()[:7] or None
        packed = os.path.join(common_dir, "packed-refs")
        if os.path.isfile(packed):
            with open(packed, encoding="utf-8") as f:
                for line in f:
                    parts = line.split()
                    if len(parts) == 2 and parts[1] == ref:
                        return parts[0][:7]
    except OSError:
        return None
    return None


def cargo_version(path: str) -> str | None:
    """The version of a Cargo.toml ([package] or [workspace.package])."""
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            text = f.read(65536)
    except OSError:
        return None
    match = re.search(r'^\s*version\s*=\s*"([^"]+)"', text, re.M)
    return match.group(1) if match else None


def script_params(path: str) -> dict | None:
    """The parameters of a PowerShell script's param() block: {name: "switch" | "value"}; None when unreadable."""
    try:
        with open(path, encoding="utf-8-sig", errors="replace") as f:
            text = f.read(400000)
    except OSError:
        return None
    start = re.search(r"(?im)^\s*param\s*\(", text)
    if not start:
        return {}
    depth, end = 0, len(text)
    for i in range(start.end() - 1, len(text)):
        if text[i] == "(":
            depth += 1
        elif text[i] == ")":
            depth -= 1
            if depth == 0:
                end = i
                break
    block = text[start.end():end]
    params = {}
    for match in re.finditer(r"((?:\[[^\]]*\]\s*)*)\$([A-Za-z_][A-Za-z0-9_]*)", block):
        attrs, name = match.group(1).lower(), match.group(2)
        if name.lower() in ("true", "false", "null"):
            continue
        params[name] = "switch" if "[switch]" in attrs else "value"
    return params


def cmd_settings(folder: str, exe_name: str, family: str) -> tuple[dict, str | None]:
    """The <FAMILY>_* settings a .cmd/.bat beside the executable sets before it runs it (set "X=..." lines, with
    %VAR% expanded): ({name: value}, the file's name). The game folder is left out: the launcher passes it."""
    prefix = family.upper() + "_"
    try:
        names = sorted(os.listdir(folder))
    except OSError:
        return {}, None
    for name in names:
        if not name.lower().endswith((".cmd", ".bat")):
            continue
        path = os.path.join(folder, name)
        try:
            with open(path, encoding="utf-8", errors="replace") as f:
                text = f.read(65536)
        except OSError:
            continue
        if exe_name.lower() not in text.lower() or "--execute" not in text:
            continue
        found = {}
        for match in re.finditer(r'(?im)\bset\s+"?(' + prefix + r'[A-Z0-9_]+)=([^"\r\n]*)"?', text):
            key, value = match.group(1).upper(), match.group(2).strip()
            if key.endswith("_GAME_DIR") or key in found:
                continue
            found[key] = re.sub(r"%([A-Za-z0-9_]+)%", lambda m: os.environ.get(m.group(1), m.group(0)), value)
        return found, name
    return {}, None


# ---------------------------------------------------------------- the adapters

def _problem(text, fix="", path=None) -> dict:
    return {"text": text, "fix": fix, "path": path}


def _exe_identity(exe: str, previous: dict | None = None) -> dict:
    try:
        stat = os.stat(exe)
    except OSError:
        return {"exe": exe, "exists": False}
    return {"exe": exe, "exists": True, "size": stat.st_size, "mtime_ns": stat.st_mtime_ns,
            "modified": stat.st_mtime, "sha256": sha256_of(exe, previous), "file_version": file_version(exe)}


def check_cli_exe(exe: str, family: str | None = None) -> dict:
    """What an executable is, by its contents: {pe, markers, family, problems}. `family` ("victory"/"leonida")
    is the one expected; None takes the one its settings show."""
    problems = []
    pe = pe_info(exe)
    if not pe["ok"]:
        problems.append(_problem(tr('{0} is not a Windows program: {1}.', os.path.basename(exe), pe["why"]),
                                 Msg('Choose the runtime executable itself, not a shortcut or an archive.'), exe))
        return {"pe": pe, "family": None, "problems": problems, "cli": False}
    if not pe["x64"]:
        problems.append(_problem(tr('{0} is not a 64-bit x64 program.', os.path.basename(exe)),
                                 Msg('The game needs a 64-bit runtime build.'), exe))
    marks = find_markers(exe, CLI_MARKERS + tuple(FAMILY_MARKERS.values()))
    cli = all(marks[m] for m in CLI_MARKERS)
    if not cli:
        problems.append(_problem(
            tr('{0} does not have the runtime command line the launcher uses ("run <game> --console ... --execute").',
               os.path.basename(exe)),
            Msg('This file is not a VIctory or Leonida runtime, or a build too different from the ones the launcher knows. A file name alone says nothing.'),
            exe))
    counts = {name: marks[marker] for name, marker in FAMILY_MARKERS.items()}
    if family is None:
        family = "leonida" if counts["leonida"] else ("victory" if counts["victory"] else None)
    if cli and family and not counts.get(family):
        problems.append(_problem(tr('{0} has no {1}_* settings: it is not a {2} build.', os.path.basename(exe),
                                    family.upper(), family.capitalize()), "", exe))
    missing = missing_dlls(exe, pe["imports"])
    if missing:
        vc = [m for m in missing if m.lower().startswith(("vcruntime", "msvcp", "concrt", "vccorlib"))]
        fix = (Msg('Install the Microsoft Visual C++ Redistributable (x64) from Microsoft, or put the DLLs the runtime package brings next to its executable.')
               if vc else Msg('Put the DLLs of the runtime package next to its executable.'))
        problems.append(_problem(tr('DLLs the runtime needs are missing: {0}.', ", ".join(missing)), fix, exe))
    return {"pe": pe, "family": family, "problems": problems, "cli": cli, "missing_dlls": missing}


class Adapter:
    id = ""
    name = Msg('Runtime')
    family = ""
    # The launcher's features this architecture takes (the rest is said as a limit when it is the active one).
    features: tuple = ()

    def detect(self, path: str) -> list[dict]:
        return []

    def inspect(self, record: dict) -> dict:
        raise NotImplementedError

    def command(self, ctx, record: dict, prepare: bool) -> dict:
        raise NotImplementedError


class LeonidaScript(Adapter):
    id = "leonida-script"
    name = Msg('Leonida (launch script)')
    family = "leonida"
    features = ("graphics", "prepare", "status", "presets")
    SCRIPT = os.path.join("scripts", "play-d3d12.ps1")
    BUILDS = ("play", "diag", "release")
    CORE_SWITCHES = ("Game", "SeriesS", "SeriesX")

    def detect(self, path):
        if os.path.isdir(path) and os.path.isfile(os.path.join(path, self.SCRIPT)):
            return [{"adapter": self.id, "path": os.path.abspath(path)}]
        return []

    def inspect(self, record):
        root = record["path"]
        problems, limits = [], []
        script = os.path.join(root, self.SCRIPT)
        params = script_params(script)
        builds = {}
        identity = {"script": script, "cargo_version": cargo_version(os.path.join(root, "d3d12", "Cargo.toml")),
                    "commit": git_commit(root)}
        if params is None:
            problems.append(_problem(Msg('The launch script cannot be read.'), "", script))
        else:
            lacking = [name for name in self.CORE_SWITCHES if name not in params]
            if lacking:
                problems.append(_problem(
                    tr('The launch script does not take {0}: it is not a Leonida launch script this launcher knows.',
                       ", ".join("-" + n for n in lacking)), "", script))
        previous = (record.get("identity") or {}).get("builds") or {}
        for build in self.BUILDS:
            exe = os.path.join(root, "d3d12", "target", build, "leonida.exe")
            if not os.path.isfile(exe):
                continue
            check = check_cli_exe(exe, "leonida")
            entry = _exe_identity(exe, previous.get(build))
            entry["ok"] = not check["problems"]
            entry["problems"] = check["problems"]
            try:
                with open(os.path.join(os.path.dirname(exe), "built-with.txt"), encoding="utf-8", errors="replace") as f:
                    entry["built_with"] = f.read(400).strip() or None
            except OSError:
                entry["built_with"] = None
            builds[build] = entry
        identity["builds"] = builds
        good = [b for b, e in builds.items() if e["ok"]]
        if not builds:
            if shutil.which("cargo"):
                limits.append(Msg('No build yet: the launch script builds leonida.exe with cargo at the first start (several minutes).'))
            else:
                problems.append(_problem(Msg('There is no leonida.exe build in d3d12\\target\\play, diag or release.'),
                                         Msg('Use a runtime package that includes its build, or build it (cargo, see the runtime\'s README).'),
                                         os.path.join(root, "d3d12", "target")))
        elif not good:
            for build, entry in builds.items():
                problems.extend(entry["problems"])
        if not powershell_exe():
            problems.append(_problem(Msg('Windows PowerShell (powershell.exe) was not found.'),
                                     Msg('It is part of Windows: repair Windows or enable it in Windows features.')))
        unknown = sorted(name for name in self.LAUNCHER_SWITCHES if params is not None and name not in params)
        if unknown and not problems:
            limits.append(tr('This launch script is older or newer than the launcher: its settings {0} are not passed.',
                             ", ".join("-" + n for n in unknown)))
        if not os.path.isfile(os.path.join(root, "d3d12", "nvidia-sdk", "DLSS", "lib", "Windows_x86_64", "rel",
                                           "nvngx_dlss.dll")):
            limits.append(Msg('No DLSS files in this runtime: DLSS is off until they are added (Tools page).'))
        main = good[0] if good else (next(iter(builds)) if builds else None)
        identity["main_build"] = main
        record.update(identity=identity, problems=problems, limits=limits, params=sorted(params or {}),
                      version=identity["cargo_version"], build=main,
                      sha256=(builds.get(main) or {}).get("sha256") if main else None)
        return record

    # The switches config.py passes (any of them missing in an older script is left out of the command).
    LAUNCHER_SWITCHES = ("Game", "Data", "SeriesS", "SeriesX", "Dlss", "NoDlss", "Lowest", "Resolution", "Stable",
                         "Log", "QuietLog", "FrameGen", "NoFrameGen", "FsrFrameGen", "FpsCap", "Sharpen",
                         "TitleGraphics", "Anisotropy", "TitleSet", "MoreText", "Fullscreen", "PresentScale",
                         "RayTracing", "MotionBlur", "NoPrecompile", "Capture", "Measure", "SkipMemoryCheck", "Build",
                         "PrepareOnly", "Preset")

    def command(self, ctx, record, prepare):
        config = ctx.module("config")
        if config is None:
            raise ApiError(tr('The "Graphics" section did not load ({0}): there is nothing to build the launch command from.',
                              ctx.module_errors.get("config", Msg('not loaded'))), status=503)
        argv = [str(word) for word in config.play_command(ctx, prepare_only=prepare)]
        shell = powershell_exe()
        if argv and argv[0].lower() in ("powershell", "powershell.exe") and shell:
            argv[0] = shell
        params = set(record.get("params") or ())
        dropped = []
        if params:
            kept, i = [], 0
            # everything up to and with "-File <script>" is PowerShell's own
            try:
                start = argv.index("-File") + 2
            except ValueError:
                start = 0
            kept = argv[:start]
            words = argv[start:]
            while i < len(words):
                word = words[i]
                if word.startswith("-") and len(word) > 1 and word[1].isalpha():
                    name = word[1:]
                    takes_value = i + 1 < len(words) and not (words[i + 1].startswith("-") and len(words[i + 1]) > 1
                                                              and words[i + 1][1].isalpha())
                    if name not in params:
                        dropped.append(word)
                        i += 2 if takes_value else 1
                        continue
                    kept.append(word)
                    if takes_value:
                        kept.append(words[i + 1])
                        i += 2
                        continue
                    i += 1
                    continue
                kept.append(word)
                i += 1
            argv = kept
        return {"argv": argv, "cwd": record["path"], "env": {}, "dropped": dropped}


class CliRuntime(Adapter):
    """One VIctory-family executable, started with its own command line."""

    def __init__(self, family: str):
        self.family = family
        self.id = family + "-cli"
        self.name = Msg('VIctory (executable)') if family == "victory" else Msg('Leonida (executable only)')
        self.features = ()

    def detect(self, path):
        if os.path.isfile(path) and path.lower().endswith(".exe"):
            return [{"adapter": self.id, "path": os.path.abspath(path)}]
        return []

    def inspect(self, record):
        exe = record["path"]
        problems, limits = [], []
        if not os.path.isfile(exe):
            problems.append(_problem(Msg('The runtime executable is gone.'), Msg('Add the runtime again from where it is now.'), exe))
            record.update(problems=problems, limits=limits, identity={"exe": exe, "exists": False})
            return record
        check = check_cli_exe(exe, self.family)
        problems.extend(check["problems"])
        identity = _exe_identity(exe, record.get("identity"))
        settings, cmd = cmd_settings(os.path.dirname(exe), os.path.basename(exe), self.family)
        identity["settings_file"] = cmd
        identity["settings"] = sorted(settings)
        record["env"] = settings
        limits.append(Msg('The Graphics page\'s settings, shader preparation ahead and the live frame numbers do not apply to this runtime: it starts the game with its own settings.'))
        if self.family == "victory":
            if cmd:
                limits.append(tr('Its settings come from {0} beside it ({1}).', cmd,
                                 tr('{0} values', len(settings))))
            else:
                limits.append(Msg('No Play-VIctory.cmd beside it: the runtime runs with its built-in defaults.'))
        else:
            limits.append(Msg('Without its launch script (scripts\\play-d3d12.ps1) the runtime runs with its built-in defaults: use the whole Leonida package for the full set of settings.'))
        record.update(identity=identity, problems=problems, limits=limits, version=identity.get("file_version"),
                      build=os.path.basename(exe), sha256=identity.get("sha256"))
        return record

    def command(self, ctx, record, prepare):
        if prepare:
            raise ApiError(Msg('This runtime cannot prepare shaders ahead: it builds them while the game runs.'),
                           status=409, stage="runtime")
        game = ctx.game_dir()
        console = _console(ctx)
        argv = [record["path"], "run", os.path.join(game, GAME_EXE), "--console", console, "--execute"]
        env = dict(record.get("env") or {})
        data = ctx.data_root()
        if self.family == "victory":
            env.setdefault("VICTORY_CACHE_DIR", os.path.join(data, "victory-cache"))
            if not any(key in env for key in ("VICTORY_LOG",)) and not os.environ.get("RUST_LOG"):
                env["VICTORY_LOG"] = "warn"
        else:
            env.setdefault("LEONIDA_CACHE_DIR", os.path.join(data, "cache-2"))
            env.setdefault("LEONIDA_DATA_DIR", os.path.join(data, "data"))
        return {"argv": argv, "cwd": os.path.dirname(record["path"]), "env": env, "dropped": []}


class VictoryScript(Adapter):
    id = "victory-script"
    name = Msg('VIctory (launch script)')
    family = "victory"
    features = ()
    SCRIPT = os.path.join("scripts", "play.ps1")
    BUILDS = ("diag", "release")

    def detect(self, path):
        if (os.path.isdir(path) and os.path.isfile(os.path.join(path, self.SCRIPT))
                and (os.path.isdir(os.path.join(path, "apps", "victory"))
                     or any(os.path.isfile(os.path.join(path, "target", b, "victory.exe")) for b in self.BUILDS))):
            return [{"adapter": self.id, "path": os.path.abspath(path)}]
        return []

    def inspect(self, record):
        root = record["path"]
        problems, limits = [], []
        script = os.path.join(root, self.SCRIPT)
        params = script_params(script) or {}
        for name in ("Exe", "Console"):
            if name not in params:
                problems.append(_problem(tr('The script does not take -{0}: not a VIctory launch script this launcher knows.', name), "", script))
        builds = {}
        previous = (record.get("identity") or {}).get("builds") or {}
        for build in self.BUILDS:
            exe = os.path.join(root, "target", build, "victory.exe")
            if os.path.isfile(exe):
                check = check_cli_exe(exe, "victory")
                entry = _exe_identity(exe, previous.get(build))
                entry["ok"], entry["problems"] = not check["problems"], check["problems"]
                builds[build] = entry
        good = [b for b, e in builds.items() if e["ok"]]
        if not builds:
            problems.append(_problem(Msg('This VIctory checkout has no build: target\\diag\\victory.exe and target\\release\\victory.exe are missing.'),
                                     Msg('Build it as its README says (cargo build), or add a VIctory release executable instead.'),
                                     os.path.join(root, "target")))
        elif not good:
            for entry in builds.values():
                problems.extend(entry["problems"])
        if not pwsh_exe():
            problems.append(_problem(Msg('PowerShell 7 (pwsh.exe), which this script needs, is not installed.'),
                                     Msg('Install PowerShell 7 from Microsoft, or add the VIctory executable itself instead of its checkout.')))
        limits.append(Msg('The Graphics page\'s settings, shader preparation ahead and the live frame numbers do not apply to this runtime: its script picks its own settings.'))
        main = "diag" if "diag" in good else (good[0] if good else None)
        identity = {"script": script, "builds": builds, "main_build": main, "commit": git_commit(root),
                    "cargo_version": cargo_version(os.path.join(root, "Cargo.toml"))}
        record.update(identity=identity, problems=problems, limits=limits, params=sorted(params),
                      version=identity["cargo_version"], build=main,
                      sha256=(builds.get(main) or {}).get("sha256") if main else None)
        return record

    def command(self, ctx, record, prepare):
        if prepare:
            raise ApiError(Msg('This runtime cannot prepare shaders ahead: it builds them while the game runs.'),
                           status=409, stage="runtime")
        shell = pwsh_exe()
        if not shell:
            raise ApiError(Msg('PowerShell 7 (pwsh.exe), which this script needs, is not installed.'), status=409,
                           stage="dependencies")
        argv = [shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", os.path.join(record["path"], self.SCRIPT),
                "-Exe", os.path.join(ctx.game_dir(), GAME_EXE), "-Console", _console(ctx)]
        build = (record.get("identity") or {}).get("main_build")
        if build and build != "diag":
            argv += ["-Build", build]
        return {"argv": argv, "cwd": record["path"], "env": {}, "dropped": []}


ADAPTERS = {a.id: a for a in (LeonidaScript(), VictoryScript(), CliRuntime("victory"), CliRuntime("leonida"))}


def _console(ctx) -> str:
    config = ctx.module("config")
    try:
        console = config.describe(ctx).get("console") if config is not None else None
    except Exception:   # noqa: BLE001 (config is another module: its failure falls back to the default)
        console = None
    return console if console in CONSOLES else "series-s"


# ---------------------------------------------------------------- identifying what a path holds

def runtime_id(adapter: str, path: str) -> str:
    return hashlib.sha1(f"{adapter}|{os.path.normcase(os.path.abspath(path))}".encode("utf-8")).hexdigest()[:12]


def _status(record: dict) -> str:
    """"unsupported" when something stops a start, "partial" when it starts but some of the launcher's features do not
    reach it, "supported" when they all do."""
    if record.get("problems") or record.get("adapter") not in ADAPTERS:
        return "unsupported"
    return "partial" if record.get("limits") else "supported"


def _label(record: dict) -> str:
    adapter = ADAPTERS.get(record.get("adapter"))
    name = str(common.localize(adapter.name)) if adapter else record.get("adapter", "?")
    parts = [name]
    if record.get("version"):
        parts.append("v" + str(record["version"]))
    build = record.get("build")
    if build:
        parts.append(build)
    commit = (record.get("identity") or {}).get("commit")
    if commit:
        parts.append(commit)
    sha = record.get("sha256")
    if sha:
        parts.append("#" + sha[:8])
    return " · ".join(parts)


def inspect(record: dict) -> dict:
    """Checks a runtime record again (files, build, compatibility) and returns it with status and label."""
    adapter = ADAPTERS.get(record.get("adapter"))
    record = dict(record)
    if adapter is None:
        record.update(problems=[_problem(tr('Unknown runtime kind "{0}".', record.get("adapter")))], limits=[])
    else:
        try:
            record = adapter.inspect(record)
        except Exception as err:   # noqa: BLE001 (a file that cannot be read must not stop the launcher)
            traceback.print_exc()
            record.update(problems=[_problem(tr('The runtime could not be checked: {0}: {1}', type(err).__name__, err))],
                          limits=[])
    if record.get("problems"):
        record["limits"] = []       # what would not apply matters only to a runtime that starts the game
    # Stored as said now (a text read back from runtimes.json is no longer a Msg); _in_language checks again in
    # another language.
    record["problems"] = common.localize(record.get("problems") or [])
    record["limits"] = common.localize(record.get("limits") or [])
    record["status"] = _status(record)
    record["label"] = _label(record)
    record["checked"] = time.time()
    record["language"] = _checked_as()          # its texts are in this language: checked again in another
    record["id"] = runtime_id(record["adapter"], record["path"])
    return record


def identify(path: str) -> list[dict]:
    """The runtimes `path` holds (a runtime folder, a checkout, or one executable), each inspected. A folder of a
    package is looked at with its executables one level down."""
    path = os.path.abspath(path)
    found: list[dict] = []
    if os.path.isfile(path):
        if not path.lower().endswith(".exe"):
            return []
        family = _family_of_exe(path)
        if family is None:
            # Not a runtime by its contents; inspected as one anyway so that the user sees why.
            family = "leonida" if "leonida" in os.path.basename(path).lower() else "victory"
        # An executable inside a Leonida checkout is that checkout's runtime.
        root = _checkout_of(path)
        if root:
            return [inspect({"adapter": "leonida-script", "path": root})]
        return [inspect({"adapter": family + "-cli", "path": path})]
    if not os.path.isdir(path):
        return []
    for adapter in (ADAPTERS["leonida-script"], ADAPTERS["victory-script"]):
        for record in adapter.detect(path):
            found.append(inspect(record))
    if found:
        return found
    for exe in _candidate_exes(path):
        family = _family_of_exe(exe)
        if family is not None:
            found.append(inspect({"adapter": family + "-cli", "path": exe}))
    return found


def _checkout_of(exe: str) -> str | None:
    parts = os.path.normpath(exe).split(os.sep)
    low = [p.lower() for p in parts]
    if len(parts) >= 5 and low[-4:-2] == ["d3d12", "target"] and low[-1] == "leonida.exe":
        root = os.sep.join(parts[:-4])
        if os.path.isfile(os.path.join(root, LeonidaScript.SCRIPT)):
            return root
    return None


def _candidate_exes(folder: str) -> list[str]:
    """The executables of a folder that may be runtimes: by size and by not being the game or a known helper."""
    out = []
    try:
        with os.scandir(folder) as found:
            entries = list(found)
    except OSError:
        return out
    for entry in entries:
        name = entry.name.lower()
        if not name.endswith(".exe") or name == GAME_EXE or name.startswith(("unins", "vc_redist", "dxsetup")):
            continue
        try:
            size = entry.stat().st_size
        except OSError:
            continue
        if 1024 * 1024 <= size <= MAX_EXE_MB * 1024 * 1024:
            out.append(entry.path)
    return out


def _family_of_exe(exe: str) -> str | None:
    """"victory" or "leonida" when the executable has the family's command line and settings; None otherwise."""
    marks = find_markers(exe, (CLI_MARKERS[0],) + tuple(FAMILY_MARKERS.values()))
    if not marks[CLI_MARKERS[0]]:
        return None
    if marks[FAMILY_MARKERS["leonida"]]:
        return "leonida"
    if marks[FAMILY_MARKERS["victory"]]:
        return "victory"
    return None


# ---------------------------------------------------------------- scanning

def drive_roots() -> list[str]:
    """The fixed drives of this PC ("C:\\", "D:\\" ...)."""
    if not common.WINDOWS:
        return ["/"]
    roots = []
    try:
        kernel = ctypes.windll.kernel32
        mask = kernel.GetLogicalDrives()
        for i, letter in enumerate(string.ascii_uppercase):
            if mask & (1 << i):
                root = f"{letter}:\\"
                if kernel.GetDriveTypeW(root) == 3:      # DRIVE_FIXED
                    roots.append(root)
    except (AttributeError, OSError):
        pass
    return roots


def _wanted(name: str) -> bool:
    low = name.lower()
    return any(word in low for word in RUNTIME_WORDS)


def scan(roots: list[str], drives: bool, progress=None, seconds: float = SCAN_SECONDS) -> dict:
    """Looks for runtimes: in each folder of `roots` (down to SCAN_DEPTH_FOLDER levels) and, with `drives`, on
    every fixed drive (its root, then only folders whose names hold one of RUNTIME_WORDS, SCAN_DEPTH_DRIVE levels).
    Returns {found: [records], looked: folders seen, stopped: why it stopped early or ""}."""
    deadline = time.monotonic() + seconds
    found: dict[str, dict] = {}
    seen = 0
    stopped = ""
    queue: list[tuple[str, int, int, bool]] = [(os.path.abspath(r), 0, SCAN_DEPTH_FOLDER, True) for r in roots if r]
    if drives:
        queue += [(root, 0, SCAN_DEPTH_DRIVE, False) for root in drive_roots()]
    visited = set()
    while queue:
        folder, depth, limit, everything = queue.pop(0)
        key = os.path.normcase(folder)
        if key in visited:
            continue
        visited.add(key)
        seen += 1
        if seen > SCAN_DIRS:
            stopped = "folders"
            break
        if time.monotonic() > deadline:
            stopped = "time"
            break
        if progress is not None and seen % 50 == 0:
            progress(None, None, folder)
        try:
            records = []
            if os.path.isfile(os.path.join(folder, LeonidaScript.SCRIPT)) or os.path.isfile(
                    os.path.join(folder, VictoryScript.SCRIPT)):
                records = identify(folder)
            else:
                for exe in _candidate_exes(folder):
                    low = os.path.basename(exe).lower()
                    if _wanted(low) or _cmd_runs(folder, low) or depth > 0 and _wanted(os.path.basename(folder)):
                        family = _family_of_exe(exe)
                        if family is not None:
                            records.append(inspect({"adapter": family + "-cli", "path": exe}))
            for record in records:
                found[record["id"]] = record
            if records and any(r["adapter"].endswith("-script") for r in records):
                continue        # a checkout: its insides are its own
            if depth >= limit:
                continue
            with os.scandir(folder) as children:
                listed = list(children)
            for entry in listed:
                if not entry.is_dir(follow_symlinks=False):
                    continue
                name = entry.name.lower()
                if name in SKIP_DIRS or name.startswith("."):
                    continue
                if everything or depth > 0 and _wanted(os.path.basename(folder)) or _wanted(name):
                    queue.append((entry.path, depth + 1, limit, everything))
        except OSError:
            continue
    return {"found": list(found.values()), "looked": seen, "stopped": stopped}


def _cmd_runs(folder: str, exe_low: str) -> bool:
    """Whether a .cmd/.bat in the folder runs this executable with --execute (a package's own starter)."""
    try:
        with os.scandir(folder) as entries:
            listed = list(entries)
        for entry in listed:
            if entry.name.lower().endswith((".cmd", ".bat")) and entry.stat().st_size < 65536:
                with open(entry.path, encoding="utf-8", errors="replace") as f:
                    text = f.read().lower()
                if exe_low in text and "--execute" in text:
                    return True
    except OSError:
        pass
    return False


# ---------------------------------------------------------------- the remembered runtimes

def _empty() -> dict:
    return {"format": FORMAT, "active": None, "runtimes": {}}


def load(ctx) -> dict:
    data = ctx.read_json(FILE, _empty())
    if not isinstance(data, dict) or not isinstance(data.get("runtimes"), dict):
        data = _empty()
    data.setdefault("active", None)
    return data


def _save(ctx, data: dict) -> None:
    ctx.write_json(FILE, data)


def remember(ctx, records: list[dict], source: str, activate: bool = False) -> dict:
    """Adds (or refreshes) runtimes; with `activate` the first one that can start the game becomes the active one."""
    with _lock:
        data = load(ctx)
        for record in records:
            old = data["runtimes"].get(record["id"]) or {}
            record = dict(record)
            record["source"] = old.get("source") or source
            record["added"] = old.get("added") or time.time()
            data["runtimes"][record["id"]] = record
        if activate or not data.get("active") or data["active"] not in data["runtimes"]:
            usable = [r for r in records if r["status"] != "unsupported"]
            if usable and (activate or not data.get("active") or data["active"] not in data["runtimes"]):
                data["active"] = usable[0]["id"]
        _save(ctx, data)
    apply(ctx)
    return data


def active(ctx) -> dict | None:
    data = load(ctx)
    record = data["runtimes"].get(data.get("active") or "")
    return record if isinstance(record, dict) else None


def apply(ctx) -> None:
    """Points the launcher at the active runtime: with a Leonida checkout, ctx.repo (where the start scripts, builds,
    DLSS files are looked for) is that checkout; otherwise it is the launcher's own folder."""
    record = active(ctx)
    app_root = getattr(ctx, "app_root", None) or ctx.repo
    ctx.app_root = app_root
    if record and record.get("adapter") == "leonida-script" and os.path.isdir(record.get("path", "")):
        ctx.repo = record["path"]
    else:
        ctx.repo = app_root


def own_places(ctx) -> list[tuple[str, str]]:
    """The launcher's own places a runtime may be in: (path, source)."""
    app_root = getattr(ctx, "app_root", None) or ctx.repo
    places = [(os.path.join(app_root, "runtime"), "bundled")]
    if os.path.isfile(os.path.join(app_root, LeonidaScript.SCRIPT)):
        places.append((app_root, "checkout"))
    return places


def discover_own(ctx) -> None:
    """At start: the runtimes in the launcher's own places, remembered (nothing else is looked at)."""
    for path, source in own_places(ctx):
        if not os.path.exists(path):
            continue
        records = identify(path)
        if not records and os.path.isdir(path):
            for name in sorted(os.listdir(path)):
                sub = os.path.join(path, name)
                if os.path.isdir(sub):
                    records += identify(sub)
        if records:
            remember(ctx, records, source)


# ---------------------------------------------------------------- what the page is told

def view(record: dict, active_id: str | None) -> dict:
    adapter = ADAPTERS.get(record.get("adapter"))
    identity = record.get("identity") or {}
    return {"id": record["id"], "adapter": record.get("adapter"), "kind": adapter.name if adapter else "?",
            "family": adapter.family if adapter else None, "path": record.get("path"), "label": record.get("label"),
            "status": record.get("status"), "status_text": STATUS_NAMES.get(record.get("status"), record.get("status")),
            "version": record.get("version"), "build": record.get("build"), "sha256": record.get("sha256"),
            "commit": identity.get("commit"), "builds": sorted((identity.get("builds") or {}).keys()),
            "settings_file": identity.get("settings_file"), "problems": record.get("problems") or [],
            "limits": record.get("limits") or [], "source": record.get("source"), "checked": record.get("checked"),
            "active": record["id"] == active_id, "features": list(adapter.features) if adapter else []}


def _checked_as() -> str:
    return f"{common.language()}/{CHECKS}"


def _in_language(ctx) -> None:
    """The remembered texts (problems, limits, labels) said in the launcher's language: a runtime checked in another
    one is checked again (its hash is kept, so that is quick)."""
    now = _checked_as()
    with _lock:
        data = load(ctx)
        stale = [key for key, record in data["runtimes"].items()
                 if isinstance(record, dict) and "id" in record and record.get("language") != now]
        if not stale:
            return
        for key in stale:
            old = data["runtimes"][key]
            fresh = inspect(old)
            fresh["source"], fresh["added"] = old.get("source"), old.get("added")
            data["runtimes"][key] = fresh
        _save(ctx, data)


def listing(ctx) -> dict:
    _in_language(ctx)
    data = load(ctx)
    items = [view(r, data.get("active")) for r in data["runtimes"].values() if isinstance(r, dict) and "id" in r]
    order = {"supported": 0, "partial": 1, "unsupported": 2}
    items.sort(key=lambda r: (not r["active"], order.get(r["status"], 3), r["label"] or ""))
    return {"runtimes": items, "active": data.get("active"), "statuses": dict(STATUS_NAMES),
            "kinds": {k: a.name for k, a in ADAPTERS.items()}, "can_pick": bool(ctx.can_run)}


def state(ctx) -> dict:
    _in_language(ctx)
    record = active(ctx)
    if record is None:
        return {"active": None}
    return {"active": view(record, record["id"])}


# ---------------------------------------------------------------- a start

def preflight(ctx, prepare: bool = False) -> list[dict]:
    """What stops a start, each {stage, text, fix, path}: the runtime, the game, the data folder. Empty: it can go."""
    out = []
    record = active(ctx)
    if record is None:
        out.append({"stage": "runtime", "text": Msg('No runtime is selected.'),
                    "fix": Msg('Settings → Runtime: add the folder or executable of a Leonida or VIctory runtime, or scan for one.'),
                    "path": None})
    else:
        fresh = inspect(record)
        if fresh.get("status") != record.get("status") or fresh.get("sha256") != record.get("sha256"):
            remember(ctx, [fresh], record.get("source") or "manual")
        if fresh["status"] == "unsupported":
            for problem in fresh.get("problems") or []:
                out.append(dict(problem, stage="runtime"))
        elif prepare and "prepare" not in ADAPTERS[fresh["adapter"]].features:
            out.append({"stage": "runtime", "path": None, "fix": Msg('Choose a Leonida runtime with its launch script for shader preparation.'),
                        "text": Msg('This runtime cannot prepare shaders ahead: it builds them while the game runs.')})
    game = ctx.game_dir()
    if not game:
        out.append({"stage": "game", "text": Msg('The game folder is not selected.'),
                    "fix": tr('Settings → Folders: choose the folder that holds {0}.', GAME_EXE), "path": None})
    elif not os.path.isdir(game):
        out.append({"stage": "game", "text": tr('The game folder does not exist: {0}.', game),
                    "fix": Msg('Choose it again: it may have been moved or its drive is not connected.'), "path": game})
    else:
        exe = os.path.join(game, GAME_EXE)
        if not os.path.isfile(exe):
            out.append({"stage": "game", "text": tr('The game folder has no {0}.', GAME_EXE),
                        "fix": tr('Choose the folder of your copy that holds {0}.', GAME_EXE), "path": game})
        else:
            pe = pe_info(exe)
            if not pe["ok"] or not pe["x64"]:
                out.append({"stage": "game", "text": tr('{0} is not a 64-bit Windows executable ({1}).', GAME_EXE,
                                                        pe["why"] or "machine " + hex(pe["machine"] or 0)),
                            "fix": Msg('Use an unmodified copy of the Xbox Series game.'), "path": exe})
    return out


def launch_plan(ctx, prepare: bool = False) -> dict:
    """The command of a start through the active runtime: {argv, cwd, env, adapter, runtime, dropped}. ApiError
    (409) naming the stage when something stops it."""
    problems = preflight(ctx, prepare)
    if problems:
        first = problems[0]
        text = tr('Cannot start ({0}): {1}', STAGE_NAMES.get(first["stage"], first["stage"]), first["text"])
        if first.get("fix"):
            text += " " + tr('What to do: {0}', first["fix"])
        raise ApiError(text, status=409, stage=first["stage"], problems=problems)
    record = active(ctx)
    adapter = ADAPTERS[record["adapter"]]
    plan = adapter.command(ctx, record, prepare)
    plan.update(adapter=adapter.id, runtime=view(record, record["id"]))
    if not os.path.isdir(plan["cwd"]):
        raise ApiError(tr('Cannot start (runtime): its folder does not exist: {0}', plan["cwd"]), status=409,
                       stage="runtime")
    return plan


STAGE_NAMES = {"runtime": Msg('runtime'), "game": Msg('game'), "data": Msg('data folder'),
               "dependencies": Msg('dependencies'), "start": Msg('start')}


# ---------------------------------------------------------------- routes

def _add(ctx, body: dict) -> dict:
    kind = common.arg_choice(body, "kind", ("folder", "file"))
    if kind == "folder":
        path = ctx.pick_folder(tr('Choose the runtime folder'), "")
    else:
        path = ctx.pick_file(tr('Choose the runtime executable'), "", ((Msg('Programs'), "*.exe"),))
    if not path:
        return dict(listing(ctx), added=[], cancelled=True)
    return _add_path(ctx, path, "manual")


def _add_path(ctx, path: str, source: str) -> dict:
    records = identify(path)
    if not records:
        raise ApiError(tr('No runtime was found in {0}. Choose the folder of a Leonida package or checkout, a VIctory checkout, or a runtime executable.', path),
                       status=404)
    remember(ctx, records, source, activate=any(r["status"] != "unsupported" for r in records) and active(ctx) is None)
    ctx.changed("runtimes")
    return dict(listing(ctx), added=[r["id"] for r in records])


def _scan(ctx, body: dict) -> dict:
    where = body.get("where") if isinstance(body.get("where"), str) else "drives"
    roots = []
    if where == "folder":
        folder = ctx.pick_folder(tr('Choose a folder to look for runtimes in'), "")
        if not folder:
            return {"cancelled": True}
        roots = [folder]
    game = ctx.game_dir()
    if where == "drives" and game:
        roots.append(os.path.dirname(os.path.abspath(game)))
    if not ctx.can_run:
        return common.preview(["scan", *roots, "drives" if where == "drives" else ""])

    def work(progress):
        result = scan(roots, drives=where == "drives", progress=progress)
        if result["found"]:
            remember(ctx, result["found"], "scan")
        ctx.changed("runtimes")
        counts = {s: sum(1 for r in result["found"] if r["status"] == s) for s in STATUSES}
        return {"found": len(result["found"]), "looked": result["looked"], "stopped": result["stopped"],
                "counts": counts,
                "text": tr('Runtimes found: {0} (supported {1}, partially {2}, unsupported {3}); folders looked at: {4}.',
                           len(result["found"]), counts["supported"], counts["partial"], counts["unsupported"],
                           result["looked"])}

    job = ctx.jobs.start("runtimes-scan", work, title=tr('Looking for runtimes'))
    return {"job": job}


def _activate(ctx, body: dict) -> dict:
    runtime = common.arg_str(body, "id", max_len=40)
    with _lock:
        data = load(ctx)
        record = data["runtimes"].get(runtime)
        if record is None:
            raise ApiError(Msg('No such runtime: add it again.'), status=404)
        fresh = inspect(record)
        fresh["source"], fresh["added"] = record.get("source"), record.get("added")
        data["runtimes"][runtime] = fresh
        if fresh["status"] == "unsupported":
            _save(ctx, data)
            reasons = "; ".join(p["text"] for p in fresh.get("problems") or [])
            raise ApiError(tr('This runtime cannot start the game: {0}', reasons), status=409,
                           problems=fresh.get("problems"))
        runner = ctx.module("runner")
        if runner is not None and callable(getattr(runner, "is_running", None)) and runner.is_running():
            raise ApiError(Msg('A start is running: switch the runtime after it ends.'), status=409)
        data["active"] = runtime
        _save(ctx, data)
    apply(ctx)
    ctx.changed()
    return listing(ctx)


def _recheck(ctx, body: dict) -> dict:
    runtime = body.get("id")
    with _lock:
        data = load(ctx)
        for key, record in list(data["runtimes"].items()):
            if runtime and key != runtime:
                continue
            fresh = inspect(record)
            fresh["source"], fresh["added"] = record.get("source"), record.get("added")
            data["runtimes"][key] = fresh
        _save(ctx, data)
    apply(ctx)
    ctx.changed("runtimes")
    return listing(ctx)


def _forget(ctx, body: dict) -> dict:
    runtime = common.arg_str(body, "id", max_len=40)
    with _lock:
        data = load(ctx)
        if runtime not in data["runtimes"]:
            raise ApiError(Msg('No such runtime.'), status=404)
        del data["runtimes"][runtime]
        if data.get("active") == runtime:
            usable = [r for r in data["runtimes"].values() if r.get("status") != "unsupported"]
            data["active"] = usable[0]["id"] if usable else None
        _save(ctx, data)
    apply(ctx)
    ctx.changed()
    return listing(ctx)


def _open(ctx, body: dict) -> dict:
    runtime = common.arg_str(body, "id", max_len=40)
    record = load(ctx)["runtimes"].get(runtime)
    if record is None:
        raise ApiError(Msg('No such runtime.'), status=404)
    path = record["path"]
    return ctx.open_folder(path if os.path.isdir(path) else os.path.dirname(path))


def routes(ctx) -> dict:
    """(METHOD, "/api/runtimes/<action>") -> handler(body) -> dict."""
    return {
        ("GET", "/api/runtimes/list"): lambda _query: listing(ctx),
        ("GET", "/api/runtimes/preflight"): lambda query: {"problems": preflight(ctx, query.get("prepare") == "1")},
        ("POST", "/api/runtimes/add"): lambda body: _add(ctx, body),
        ("POST", "/api/runtimes/scan"): lambda body: _scan(ctx, body),
        ("POST", "/api/runtimes/activate"): lambda body: _activate(ctx, body),
        ("POST", "/api/runtimes/recheck"): lambda body: _recheck(ctx, body),
        ("POST", "/api/runtimes/forget"): lambda body: _forget(ctx, body),
        ("POST", "/api/runtimes/open-folder"): lambda body: _open(ctx, body),
    }


def start(ctx) -> None:
    """At the launcher's start: the runtimes of its own places are remembered, an explicit one (--runtime / --repo)
    too, and the launcher is pointed at the active one."""
    ctx.app_root = getattr(ctx, "app_root", None) or ctx.repo
    try:
        discover_own(ctx)
        given = getattr(ctx, "runtime_argument", None)
        if given:
            records = identify(given)
            if records:
                remember(ctx, records, "argument", activate=True)
    except Exception:   # noqa: BLE001 (a runtime that cannot be read must not stop the launcher)
        traceback.print_exc()
    apply(ctx)
    ctx.changed()       # a page that asked before this ran (the server answers from its first moment) asks again


def stop(ctx) -> None:
    return None
