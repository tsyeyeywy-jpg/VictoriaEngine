"""VICTORA Engine Launcher backend: mods and saves (owner: LIBRARY).

A window over two tested tools of the repository, never a second copy of them:

    tools/leonida_mods.py    mods/<folder>/mod.json: load_mods, swap_conflicts, set_enabled_in_manifest
    tools/leonida_saves.py   the D3D12 runtime's save containers: scan, backup, restore, duplicate, delete,
                             export_blob, import_blob, describe, hexdump, strings

Each tool is loaded once, by path, and the sys.modules entry is reused: the core's _mods_module/_saves_module run the
file again at every call, which gives every call its own ModsError/SaveError class (an `except` of the first one
never catches the second). So this module calls the tools directly and not core.list_mods/core.set_mod_enabled.

What the page names is looked up, never used as a path: a mod by its folder name in the listing of the mods folder,
a save container by "<user>/<configuration>/<folder>" in a fresh scan, a backup by its file name in the backups
folder. A path only ever comes from the PC's own file dialog (ctx.pick_file), for exporting and importing a blob.

Every change to the saves is refused while the game runs, as the first launcher refuses them: the runner's
busy_kind() (its game, or its shader preparation), else the run's own status file (%LOCALAPPDATA%\\Leonida\\
run-status.json, rewritten once a second by leonida.exe) naming a live process, else (outside tests) a leonida.exe in
the process list (ctx.game_running: one NtQuerySystemInformation call; tasklist only when that cannot be asked).
Toggling a mod is allowed meanwhile: the runtime reads the manifests when it starts (and at F4 > Mods > Reload Lua
mods).

What the D3D12 runtime does with a mod (checked in d3d12/crates, 2026-12-02): leonida.exe reads mod.json for its Lua
mods only ("script", "enabled", "name": crates/leonida-lua/src/manifest.rs). "archetype_swaps" and "camera" are the
format of the PE-loader runtime gta6rt (docs/modding.md), where a swap is not applied until the archetype lookup's
address is known. A swap names models, not files: "conflict" here is two enabled mods swapping the same model, the
mod manager's own swap_conflicts, and the mod check looks at the files a manifest does name (its Lua script).
"""
from __future__ import annotations

import contextlib
import importlib.util
import os
import re
import stat
import sys
import threading
import time
import traceback
import urllib.parse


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

MAX_SCRIPT = 1 << 20            # the largest Lua script the runtime reads (MAX_SCRIPT, leonida-lua manifest.rs)
DESCRIBE_PREFIX = 1 << 20       # bytes of a blob read to tell packed from plain in the list
VIEW_LIMIT = 64 << 20           # bytes of a blob read for the viewer (beyond: the first part only)
IMPORT_LIMIT = 256 << 20        # a file bigger than this is not taken as a blob
STATUS_FRESH_S = 600            # a status file older than this does not count as a running game
JOB_NAME = "library-saves"      # one save job at a time (Jobs.start(unique=True))
RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}
DOCS = {"lua": ("docs/lua-modding.md", "Lua-моды"), "format": ("docs/modding.md", "Формат mod.json")}

_saves_busy = threading.Lock()      # one change of the saves at a time (a job and a request alike)
_mods_lock = threading.Lock()       # one manifest write at a time
_cache_lock = threading.Lock()
_describe_cache: dict = {}          # (path, size, mtime) -> describe() of the blob's first bytes


# ---------------------------------------------------------------- the tools, loaded once

def _tool(ctx, name: str):
    """tools/<name>.py beside the core, loaded once under its own name (the sys.modules entry is reused)."""
    folder = os.path.dirname(os.path.abspath(ctx.core.__file__))
    return common.load_by_path(name, os.path.join(folder, name + ".py"))


def mods_tool(ctx):
    return _tool(ctx, "leonida_mods")


def saves_tool(ctx):
    return _tool(ctx, "leonida_saves")


# ---------------------------------------------------------------- is the game running?

def status_file(ctx) -> str:
    """The file leonida.exe rewrites once a second while it runs (LEONIDA_STATUS_FILE of play-nvidia.ps1). In an
    isolated context (tests) one inside its own settings folder, so a test never reads the PC's real run."""
    if ctx.isolated:
        return os.path.join(ctx.settings_dir, "run-status.json")
    return os.path.join(ctx.core.local_data_dir(), "Leonida", "run-status.json")


def _status_says_running(ctx) -> bool:
    """Whether the run's status file names a live process that has not ended and wrote the file lately."""
    try:
        status = ctx.core.read_status(status_file(ctx))
    except Exception:
        traceback.print_exc()
        status = None
    if not status or status.get("ended") is not None or status.get("exit_code") is not None:
        return False
    pid = status.get("pid")
    updated = status.get("updated_unix_ms")
    if not isinstance(pid, int) or isinstance(pid, bool) or not isinstance(updated, (int, float)):
        return False
    if time.time() * 1000 - updated > STATUS_FRESH_S * 1000:
        return False
    return common.process_alive(pid)


def running_reason(ctx) -> str | None:
    """Why the saves may not be changed now: "prepare" while this launcher's shader preparation (-PrepareOnly) runs,
    "runner" while a game this launcher started runs, "status" when the run's status file names a live process,
    "process" when (outside tests) a leonida.exe runs that says nothing of itself: a direct `leonida.exe run`
    without LEONIDA_STATUS_FILE, or a scripted start in the seconds before its first status write (ctx.game_running:
    one process-list call, NtQuerySystemInformation; tasklist only when that cannot be asked, as the first launcher's
    core.game_running). None when nothing runs."""
    runner = ctx.module("runner")
    if runner is not None:
        try:
            kind = runner.busy_kind() if callable(getattr(runner, "busy_kind", None)) else None
            if kind == "prepare":
                return "prepare"
            if kind == "play" or runner.is_running():
                return "runner"
        except Exception:   # another agent's module: its mistake must not hide a running game or break this page
            traceback.print_exc()
    if _status_says_running(ctx):
        return "status"
    if not ctx.isolated:    # (a test's context never looks at the PC's own processes)
        try:
            if ctx.game_running():
                return "process"
        except Exception:
            traceback.print_exc()
    return None


def running_answer(reason: str | None) -> dict:
    """What the pages are told of it: {game_running (the game itself, not the shader preparation), busy (the saves
    may not be changed: either of them), running_reason}."""
    return {"game_running": reason not in (None, "prepare"), "busy": reason is not None, "running_reason": reason}


def _refuse_while_running(ctx, what: str) -> None:
    """ApiError (409) while the game or this launcher's shader preparation runs: the words of
    ctx.require_no_game, with the reason in the details."""
    reason = running_reason(ctx)
    if reason == "prepare":
        raise ApiError(f"Идёт подготовка шейдеров: дождитесь её конца или остановите её, чтобы {what}.", status=409,
                       game_running=False, running_reason=reason)
    if reason:
        raise ApiError(f"Игра запущена: закройте её, чтобы {what}.", status=409, game_running=True,
                       running_reason=reason)


@contextlib.contextmanager
def _saves_exclusive():
    if not _saves_busy.acquire(blocking=False):
        raise ApiError("С сохранениями уже выполняется другое действие: дождитесь его конца.", status=409)
    try:
        yield
    finally:
        _saves_busy.release()


# ---------------------------------------------------------------- mods: Russian words for the tool's messages

_MOD_ERRORS = (
    (r"mod\.json is UTF-16; save it as UTF-8", "mod.json сохранён в UTF-16: пересохраните его в UTF-8."),
    (r"mod\.json is not UTF-8.*", "mod.json не в кодировке UTF-8."),
    (r"mod\.json is not valid JSON \(.* at line (\d+), column (\d+)\)",
     "mod.json — не JSON: ошибка в строке {0}, столбец {1}."),
    (r"cannot read mod\.json: (.*)", "mod.json не читается: {0}"),
    (r"mod\.json is not a JSON object", "mod.json должен быть объектом JSON: {{ ... }}."),
    (r'"enabled" must be true or false', "«enabled» должен быть true или false."),
    (r'"archetype_swaps" must be a list', "«archetype_swaps» должен быть списком."),
    (r'(archetype_swaps\[\d+\]) needs "from" and "to" model names', "{0}: нужны имена моделей «from» и «to»."),
    (r'(archetype_swaps\[\d+\]) "when" can only be "always".*',
     "{0}: «when» может быть только «always», пока игра не сообщает, какая идёт миссия."),
    (r"(archetype_swaps\[\d+\]) swaps a model with itself", "{0} заменяет модель ею же."),
    (r"(archetype_swaps\[\d+\]) (.*) -> (.*?): (.*)", "{0} {1} → {2}: неверное имя модели ({3})."),
    (r'"camera" must be an object', "«camera» должен быть объектом."),
    (r'"camera": "view_mode" must be .*', "camera: «view_mode» — «first_person» или «default»."),
    (r'"camera": "first_person_value" must be .*', "camera: «first_person_value» — целое от 0 до 255."),
    (r'"camera": "contexts" must be .*', "camera: «contexts» — список целых от 0 до 4294967295."),
)

_MOD_WARNINGS = (
    (r'"name" is not a string; the folder name is shown instead', "«name» — не строка: показано имя папки."),
    (r'"game_version" is not a string; gta6rt ignores it', "«game_version» — не строка: рантайм его не читает."),
    (r"(archetype_swaps\[\d+\]) repeats (archetype_swaps\[\d+\]); the later swap wins",
     "{0} повторяет {1}: действует последняя замена."),
)

_SAVE_ERRORS = (
    (r"There are no saves to back up\.?", "Сохранений нет: копировать нечего."),
    (r"Not a save backup: unexpected entry (.*)\.", "Это не резервная копия сохранений: в архиве лишняя запись {0}."),
    (r"Not a ZIP file: (.*)", "Файл копии повреждён: это не ZIP-архив ({0})."),
    (r"The backup is empty\.?", "Резервная копия пуста."),
    (r"This container has no readable version\.?", "У этого сохранения нет читаемой версии."),
    (r"A container named (.*) already exists\.?", "Сохранение с именем «{0}» уже есть."),
    (r"A container name has .*", "Имя: латинские буквы, цифры и _ . - , не длиннее 256 символов."),
    (r"The file is empty\.?", "Файл пуст: блок не заменён."),
)

_PROBLEMS = {
    "no version has a readable manifest": "ни у одной версии нет читаемого манифеста",
    "no version folder": "нет ни одной папки версии",
}


def _russian(text: str, table) -> str | None:
    for pattern, words in table:
        match = re.fullmatch(pattern, text, flags=re.S)
        if match:
            return words.format(*match.groups())
    return None


def _mod_error(text: str, folders: set) -> dict:
    """One line of load_mods' errors ("<folder>: <why>") as {folder, text, original}."""
    folder, _sep, rest = text.partition(": ")
    if folder not in folders:
        folder, rest = None, text
    words = _russian(rest, _MOD_ERRORS)
    return {"folder": folder, "text": words or f"mod.json не принят: {rest}", "original": text}


def _save_error(err: Exception) -> str:
    text = str(err)
    return _russian(text, _SAVE_ERRORS) or f"Ошибка сохранений: {text}"


def _os_error(err: OSError) -> str:
    return err.strerror or str(err)


# ---------------------------------------------------------------- mods

def mods_folder(ctx) -> str:
    return os.path.abspath(ctx.mods_dir())


def runtime_mods_folder(ctx) -> str | None:
    """The folder leonida.exe takes its mods from when LEONIDA_MODS is not set: the first "mods" folder beside the
    executable (d3d12\\target\\<build>) or up to five folders above it (leonida-lua manifest.rs mods_dir); None
    when there is none."""
    at = os.path.join(ctx.repo, "d3d12", "target", "play")
    for _ in range(6):
        candidate = os.path.join(at, "mods")
        if os.path.isdir(candidate):
            return os.path.abspath(candidate)
        parent = os.path.dirname(at)
        if parent == at:
            break
        at = parent
    return None


def _same_path(a: str | None, b: str | None) -> bool:
    return bool(a) and bool(b) and os.path.normcase(os.path.abspath(a)) == os.path.normcase(os.path.abspath(b))


def more_text(ctx) -> list[str]:
    """Cross-module (config.play_command merges these words into its one -MoreText): LEONIDA_MODS=<the mods folder>
    when the folder in use is not the one leonida.exe finds by itself (runtime_mods_folder), so that a start loads
    the mods this page lists. [] when the runtime finds that folder anyway, when the folder does not exist yet, or
    when its path cannot be passed that way (a ";" separates -MoreText's pairs)."""
    folder = mods_folder(ctx)
    if not os.path.isdir(folder) or ";" in folder or _same_path(runtime_mods_folder(ctx), folder):
        return []
    return [f"LEONIDA_MODS={folder}"]


def _inside(path: str, folder: str) -> bool:
    try:
        path, folder = os.path.normcase(os.path.abspath(path)), os.path.normcase(os.path.abspath(folder))
        return os.path.commonpath([path, folder]) == folder
    except ValueError:
        return False


def _mod_folders(folder: str) -> list[str]:
    """The subfolders that have a mod.json, by name (as the runtime's folders() and load_mods take them)."""
    try:
        names = sorted(os.listdir(folder))
    except OSError:
        return []
    return [n for n in names if os.path.isdir(os.path.join(folder, n)) and
            os.path.isfile(os.path.join(folder, n, "mod.json"))]


def _safe_script(path: str) -> bool:
    """The runtime's rule for "script" (check_script_path in leonida-lua manifest.rs): a plain relative path of
    ordinary names, "/" between them, ending in .lua."""
    if not path or len(path) > 200 or any(c in path for c in '\0:\\*?"<>|'):
        return False
    for part in path.split("/"):
        if part in ("", ".", ".."):
            return False
        stem = part.split(".", 1)[0].upper()
        if stem in RESERVED or part.endswith((".", " ")):
            return False
    return path.lower().endswith(".lua")


def _script_info(mod_path: str, raw: dict) -> dict | None:
    """The Lua script a manifest names, as the runtime will look for it; None when it names none."""
    if "script" not in raw:
        return None
    value = raw.get("script")
    info = {"path": value if isinstance(value, str) else None, "exists": False, "size": None, "problem": None}
    if not isinstance(value, str) or not _safe_script(value):
        info["problem"] = ("«script» должен быть путём к файлу .lua внутри папки мода (без «..», «\\», диска и "
                           "имён устройств): рантайм не загрузит этот мод.")
        return info
    full = os.path.join(mod_path, *value.split("/"))
    try:
        st = os.stat(full)
    except OSError:
        info["problem"] = f"Скрипта {value} нет в папке мода: рантайм не загрузит этот мод."
        return info
    if not stat.S_ISREG(st.st_mode):
        info["problem"] = f"{value} — не файл: рантайм не загрузит этот мод."
        return info
    info.update(exists=True, size=st.st_size)
    if st.st_size == 0:
        info["problem"] = f"Скрипт {value} пуст: мод ничего не сделает."
    elif st.st_size > MAX_SCRIPT:
        info["problem"] = f"Скрипт {value} больше 1 МБ: рантайм читает скрипт не больше 1 МБ."
    return info


def _text_field(raw: dict, key: str) -> str | None:
    value = raw.get(key)
    if isinstance(value, (int, float)) and not isinstance(value, bool) and key == "version":
        value = str(value)
    return value.strip()[:500] if isinstance(value, str) and value.strip() else None


def survey(ctx) -> dict:
    """Everything the Mods page shows: the mods with their swaps, script and camera, the manifests that did not read,
    the swap and camera conflicts and the counts. Reads only the small mod.json files and stats the scripts."""
    tool = mods_tool(ctx)
    folder = mods_folder(ctx)
    try:
        mods, errors = tool.load_mods(folder)
    except tool.ModsError as err:
        raise ApiError(f"Папку модов не прочитать: {err}", status=500) from None
    overrides, conflicts = tool.swap_conflicts(mods)
    names = {m.folder: m.name for m in mods}
    rows = []
    camera_owner = None
    camera_conflicts = []
    for mod in mods:
        raw = mod.raw if isinstance(mod.raw, dict) else {}
        script = _script_info(os.path.join(folder, mod.folder), raw)
        warnings = []
        for warning in mod.warnings:
            if "changes nothing" in warning:
                if script is None:
                    warnings.append("Мод ничего не меняет: в нём нет ни скрипта, ни замен моделей, ни камеры.")
                continue
            warnings.append(_russian(warning, _MOD_WARNINGS) or warning)
        swaps = []
        for index, swap in enumerate(mod.swaps):
            entry = {"from": swap.from_name, "to": swap.to_name, "from_hash": f"0x{swap.from_id:08X}",
                     "to_hash": f"0x{swap.to_id:08X}", "overrides": overrides.get((mod.folder, index))}
            swaps.append(entry)
        camera = None
        if mod.camera is not None:
            camera = {"view_mode": mod.camera.view_mode, "first_person_value": mod.camera.first_person_value,
                      "contexts": list(mod.camera.contexts), "overrides": None}
            if mod.enabled:
                if camera_owner is not None:
                    camera["overrides"] = camera_owner
                    camera_conflicts.append({"winner": mod.folder, "winner_name": mod.name,
                                             "overrides": camera_owner, "overrides_name": names.get(camera_owner)})
                camera_owner = mod.folder
        kinds = [kind for kind, present in (("lua", script is not None), ("swaps", bool(swaps)),
                                            ("camera", camera is not None)) if present]
        rows.append({
            "id": mod.folder, "folder": mod.folder, "name": mod.name, "enabled": bool(mod.enabled),
            "description": _text_field(raw, "description"), "author": _text_field(raw, "author"),
            "version": _text_field(raw, "version"), "game_version": mod.game_version or None,
            "swaps": swaps, "swap_count": len(swaps), "script": script, "camera": camera, "kinds": kinds,
            "warnings": warnings, "conflict": any(s["overrides"] for s in swaps) or bool(camera and camera["overrides"]),
            "overridden": False, "manifest": os.path.join(folder, mod.folder, tool.MANIFEST),
        })
    losers = {c["overrides"] for c in conflicts} | {c["overrides"] for c in camera_conflicts}
    for row in rows:
        row["overridden"] = row["folder"] in losers
        row["conflict"] = row["conflict"] or row["overridden"]
    pairs = [{"model": c["from"], "model_hash": c["from_hash"], "winner": c["winner"],
              "winner_name": names.get(c["winner"], c["winner"]), "overrides": c["overrides"],
              "overrides_name": names.get(c["overrides"], c["overrides"])} for c in conflicts]
    listed = _mod_folders(folder)
    runtime = runtime_mods_folder(ctx)
    enabled = [r for r in rows if r["enabled"]]
    passed = bool(more_text(ctx))
    return {
        "folder": folder,
        "exists": os.path.isdir(folder),
        "runtime_folder": runtime,
        # Whether leonida.exe finds this folder by itself, and whether a start from this launcher passes it as
        # LEONIDA_MODS (more_text) because it does not: with either, a start loads this folder's mods.
        "runtime_reads_this": _same_path(runtime, folder),
        "passed_as_env": passed,
        "mods": rows,
        "errors": [_mod_error(text, set(listed)) for text in errors],
        "conflicts": pairs,
        "camera_conflicts": camera_conflicts,
        "counts": {
            "total": len(rows), "enabled": len(enabled), "broken": len(errors),
            "lua": sum(1 for r in rows if r["script"] is not None),
            "lua_enabled": sum(1 for r in enabled if r["script"] is not None),
            "swaps_active": len(tool.active_swaps(mods)),
            "conflicts": len(pairs) + len(camera_conflicts),
        },
    }


def check_mods(ctx) -> dict:
    """"Проверить моды": every manifest reads by the runtime's rules, every script it names is there, inside the
    folder, not empty and not over the runtime's 1 MiB, and no two enabled mods change the same model or camera."""
    data = survey(ctx)
    problems = []
    for error in data["errors"]:
        problems.append({"folder": error["folder"], "level": "bad", "text": error["text"]})
    for row in data["mods"]:
        script = row["script"]
        if script and script["problem"]:
            problems.append({"folder": row["folder"], "level": "bad" if row["enabled"] else "warn",
                             "text": script["problem"]})
        for warning in row["warnings"]:
            problems.append({"folder": row["folder"], "level": "warn", "text": warning})
    for pair in data["conflicts"]:
        problems.append({"folder": pair["winner"], "level": "warn",
                         "text": f"«{pair['winner_name']}» и «{pair['overrides_name']}» меняют одну модель "
                                 f"{pair['model']}: действует «{pair['winner_name']}» (папки грузятся по имени)."})
    for pair in data["camera_conflicts"]:
        problems.append({"folder": pair["winner"], "level": "warn",
                         "text": f"«{pair['winner_name']}» и «{pair['overrides_name']}» оба задают камеру: "
                                 f"действует «{pair['winner_name']}»."})
    bad = sum(1 for p in problems if p["level"] == "bad")
    return {"checked": data["counts"]["total"] + data["counts"]["broken"], "problems": problems, "bad": bad,
            "warn": len(problems) - bad, "ok": not problems, "checked_at": time.time()}


def _find_mod(ctx, folder_name: str):
    data = survey(ctx)
    for row in data["mods"]:
        if row["folder"] == folder_name:
            return data, row
    raise ApiError("Такого мода нет в списке: обновите страницу.", status=404)


def set_mod_enabled(ctx, folder_name: str, enabled: bool) -> dict:
    """Writes "enabled" into the listed mod's mod.json the way the mod manager does; returns the mod as it is now."""
    tool = mods_tool(ctx)
    _data, row = _find_mod(ctx, folder_name)
    with _mods_lock:
        try:
            tool.set_enabled_in_manifest(row["manifest"], bool(enabled))
        except tool.ModsError as err:
            raise ApiError(f"mod.json не записан: {err}", status=500) from None
        except OSError as err:
            raise ApiError(f"mod.json не записан: {_os_error(err)}", status=500) from None
    ctx.changed("library")
    _data, row = _find_mod(ctx, folder_name)
    return row


def read_doc(ctx, key: str) -> dict:
    relative, title = DOCS[key]
    path = os.path.join(ctx.repo, *relative.split("/"))
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read(512 * 1024)
    except OSError as err:
        raise ApiError(f"Руководство не найдено ({relative}): {_os_error(err)}", status=404) from None
    return {"doc": key, "title": title, "file": relative, "text": text}


# ---------------------------------------------------------------- saves

def _save_paths(ctx):
    tool = saves_tool(ctx)
    data = os.path.abspath(ctx.data_root())
    return tool, data, tool.saves_root(data), tool.backups_dir(data)


def _scan(tool, root: str) -> list:
    try:
        return tool.scan(root)
    except OSError as err:
        raise ApiError(f"Папку сохранений не прочитать: {_os_error(err)}", status=500) from None


def container_id(c) -> str:
    return f"{c.user}/{c.config}/{c.folder}"


def _find_container(tool, root: str, ident: str):
    for c in _scan(tool, root):
        if container_id(c) == ident:
            return c
    raise ApiError("Такого сохранения уже нет: обновите список.", status=404)


def _find_blob(c, index: int):
    for blob in c.blobs:
        if blob.index == index:
            if not os.path.isfile(blob.path):
                raise ApiError(f"Файла блока «{blob.name}» нет на диске.", status=404)
            return blob
    raise ApiError("В этом сохранении нет такого блока: обновите список.", status=404)


def _blob_info(tool, blob) -> dict | None:
    """describe() of the blob's first MiB (enough to tell a packed body from a plain one), kept while the file is
    unchanged."""
    key = (blob.path, blob.size, blob.modified)
    with _cache_lock:
        hit = _describe_cache.get(key)
    if hit is not None:
        return hit
    try:
        with open(blob.path, "rb") as f:
            head = f.read(DESCRIBE_PREFIX)
    except OSError:
        return None
    info = tool.describe(head)
    info["size"] = blob.size
    with _cache_lock:
        if len(_describe_cache) > 512:
            _describe_cache.clear()
        _describe_cache[key] = info
    return info


def explain(info: dict) -> str:
    """tools/leonida_saves.explain in Russian (docs/launcher.md, "Saves: what the bytes are")."""
    if info.get("kind") == "asav" and info.get("packed"):
        return (f"Тело сохранения упаковано (энтропия {info.get('payload_entropy', info['entropy']):.2f} из 8): "
                "сжато или зашифровано, и лаунчер не пытается его раскодировать. Правка не поддерживается; "
                "резервная копия, восстановление, дублирование и экспорт работают.")
    if info.get("kind") == "asav":
        return (f"Открытый контейнер ASAV (вид {info.get('asav_kind')}). В его заголовке контрольная сумма, "
                "алгоритм которой не известен (docs/saves.md), поэтому значения здесь не правятся: экспортируйте "
                "блок, измените его своим инструментом и импортируйте — будет сделана резервная копия и записана "
                "новая версия.")
    if info.get("packed"):
        return (f"Байты похожи на сжатые или зашифрованные (энтропия {info['entropy']:.2f} из 8). Правка не "
                "поддерживается.")
    if info.get("kind") == "text":
        return "Текстовый блок. Просмотр только для чтения; экспорт и импорт заменяют блок целиком."
    return "Формат не известен. Просмотр только для чтения; экспорт и импорт заменяют блок целиком."


def _container_row(tool, c) -> dict:
    blobs = []
    packed = False
    plain_asav = False
    missing = []
    for blob in c.blobs:
        present = os.path.isfile(blob.path)
        info = _blob_info(tool, blob) if present else None
        if not present:
            missing.append(blob.name)
        if info:
            packed = packed or bool(info.get("packed"))
            plain_asav = plain_asav or (info.get("kind") == "asav" and not info.get("packed"))
        blobs.append({"index": blob.index, "name": blob.name, "size": blob.size if present else None,
                      "modified": blob.modified or None, "present": present,
                      "kind": info.get("kind") if info else None, "packed": bool(info and info.get("packed")),
                      "entropy": info.get("entropy") if info else None,
                      "payload_entropy": info.get("payload_entropy") if info else None})
    if c.problem:
        status, note = "broken", f"Не читается: {_PROBLEMS.get(c.problem, c.problem)}."
    elif missing:
        status, note = "broken", "Нет файла блока: " + ", ".join(missing) + "."
    elif packed:
        status, note = "packed", "Упаковано (сжато или зашифровано): правка не поддерживается."
    elif plain_asav:
        status, note = "plain", "Открытый формат ASAV."
    else:
        status, note = "unknown", "Формат не известен."
    return {"id": container_id(c), "name": c.name or None, "display": c.display or None, "folder": c.folder,
            "user": c.user, "config": c.config, "version": c.version or None, "highest": c.highest or None,
            "size": c.size, "modified": c.modified or None, "blobs": blobs, "status": status, "note": note}


def _folder_label(folder: str) -> str:
    """A container's name as its folder writes it: the part before "~", the %XX escapes decoded."""
    return urllib.parse.unquote(folder.rsplit("~", 1)[0], errors="replace")


def _backup_kind(name: str) -> str:
    label = re.sub(r"^\d{8}-\d{6}-?", "", name[:-4] if name.lower().endswith(".zip") else name)
    if label.startswith("before-restore"):
        return "before-restore"
    if label.startswith("before-import"):
        return "before-import"
    return "manual"


def _backup_rows(tool, backups: str) -> list[dict]:
    rows = []
    for path in tool.list_backups(backups):
        name = os.path.basename(path)
        try:
            st = os.stat(path)
        except OSError:
            continue
        row = {"name": name, "size": st.st_size, "modified": st.st_mtime, "kind": _backup_kind(name),
               "containers": [], "error": None}
        try:
            prefixes = sorted(tool.zip_containers(path))
            row["containers"] = [{"id": p, "name": _folder_label(p.rsplit("/", 1)[-1])} for p in prefixes]
        except tool.SaveError as err:
            row["error"] = _save_error(err)
        except OSError as err:
            row["error"] = f"Не читается: {_os_error(err)}"
        rows.append(row)
    return rows


def _deleted_count(backups: str) -> int:
    try:
        return len(os.listdir(os.path.join(backups, "deleted")))
    except OSError:
        return 0


def list_saves(ctx) -> dict:
    tool, data, root, backups = _save_paths(ctx)
    containers = [_container_row(tool, c) for c in _scan(tool, root)]
    reason = running_reason(ctx)
    return {"data_dir": data, "root": root, "root_exists": os.path.isdir(root), "backups_dir": backups,
            "containers": containers, "backups": _backup_rows(tool, backups),
            "deleted": _deleted_count(backups), **running_answer(reason),
            "total_size": sum(c["size"] for c in containers),
            "newest": max((c["modified"] or 0 for c in containers), default=0) or None}


def _label(text: str) -> str:
    """A container name made fit for a backup's file name ("Slot 1/a" -> "Slot_1_a"), at most 40 characters."""
    return re.sub(r"[^A-Za-z0-9_-]+", "_", text).strip("_")[:40]


def _find_backup(tool, backups: str, name: str) -> str:
    for path in tool.list_backups(backups):
        if os.path.basename(path) == name:
            return path
    raise ApiError("Такой резервной копии нет: обновите список.", status=404)


def check_copy_name(tool, name: str) -> None:
    """The name of a duplicate: the runtime's rule for container names (valid_container_name) and, on top of it, no
    separators, no "..", no leading dot and no Windows device name."""
    if not name:
        raise ApiError("Введите имя копии.")
    if "/" in name or "\\" in name:
        raise ApiError("В имени копии не может быть «/» и «\\».")
    if ".." in name:
        raise ApiError("В имени копии не может быть «..».")
    if name.startswith(".") or name.endswith("."):
        raise ApiError("Имя копии не может начинаться или кончаться точкой.")
    if name.split(".", 1)[0].upper() in RESERVED:
        raise ApiError(f"Имя «{name}» зарезервировано Windows: выберите другое.")
    if not tool.valid_container_name(name):
        raise ApiError("Имя копии: латинские буквы, цифры, «_», «.» и «-», без пробелов, не длиннее 256 символов.")


def start_backup(ctx, ident: str = "") -> dict:
    """A ZIP of one container (by id) or of all of them in <data>\\save-backups, as a job."""
    tool, _data, root, backups = _save_paths(ctx)
    _refuse_while_running(ctx, "сделать резервную копию сохранений")
    if ident:
        chosen = [_find_container(tool, root, ident)]
        title = f"Резервная копия «{chosen[0].name or chosen[0].folder}»"
    else:
        chosen = None
        if not _scan(tool, root):
            raise ApiError("Сохранений нет: копировать нечего.", status=404)
        title = "Резервная копия всех сохранений"

    def work(progress):
        progress(None, None, "Упаковка в ZIP…")
        with _saves_exclusive():
            _refuse_while_running(ctx, "сделать резервную копию сохранений")
            containers = chosen if chosen is not None else _scan(tool, root)
            label = _label(containers[0].name or containers[0].folder) if chosen is not None else ""
            try:
                path = tool.backup(root, backups, containers, label=label)
            except tool.SaveError as err:
                raise ApiError(_save_error(err), status=409) from None
            except OSError as err:
                raise ApiError(f"Резервная копия не записана: {_os_error(err)}", status=500) from None
        ctx.changed("library")
        progress(1, 1, f"Записано: {os.path.basename(path)}")
        return {"backup": os.path.basename(path), "size": os.path.getsize(path), "containers": len(containers)}

    return {"job": ctx.jobs.start(JOB_NAME, work, title=title)}


def start_restore(ctx, name: str) -> dict:
    """Puts the containers of a listed backup back (the current saves are backed up first), as a job."""
    tool, _data, root, backups = _save_paths(ctx)
    _refuse_while_running(ctx, "восстановить сохранения")
    path = _find_backup(tool, backups, name)
    try:
        prefixes = sorted(tool.zip_containers(path))
    except tool.SaveError as err:
        raise ApiError(_save_error(err), status=400) from None
    except OSError as err:
        raise ApiError(f"Копия не читается: {_os_error(err)}", status=500) from None
    names = [_folder_label(p.rsplit("/", 1)[-1]) for p in prefixes]

    def work(progress):
        progress(None, None, "Копия текущих сохранений и восстановление…")
        with _saves_exclusive():
            _refuse_while_running(ctx, "восстановить сохранения")
            try:
                before = tool.restore(root, backups, path)
            except tool.SaveError as err:
                raise ApiError(_save_error(err), status=409) from None
            except OSError as err:
                raise ApiError(f"Восстановление прервано: {_os_error(err)}. Сохранения до него лежат в "
                               "save-backups (копия before-restore).", status=500) from None
        ctx.changed("library")
        progress(1, 1, "Восстановлено: " + ", ".join(names[:3]) + (" и другие" if len(names) > 3 else ""))
        return {"restored": names, "before": os.path.basename(before) if before else ""}

    job = ctx.jobs.start(JOB_NAME, work, title=f"Восстановление из «{name}»")
    return {"job": job, "containers": names}


def duplicate(ctx, ident: str, new_name: str) -> dict:
    tool, _data, root, _backups = _save_paths(ctx)
    check_copy_name(tool, new_name)
    _refuse_while_running(ctx, "дублировать сохранение")
    with _saves_exclusive():
        found = _scan(tool, root)
        source = next((c for c in found if container_id(c) == ident), None)
        if source is None:
            raise ApiError("Такого сохранения уже нет: обновите список.", status=404)
        if any(c.name == new_name and c.user == source.user and c.config == source.config for c in found):
            raise ApiError(f"Сохранение с именем «{new_name}» уже есть.", status=409)
        try:
            target = tool.duplicate(root, source, new_name)
        except tool.SaveError as err:
            raise ApiError(_save_error(err), status=409) from None
        except OSError as err:
            raise ApiError(f"Копия не записана: {_os_error(err)}", status=500) from None
    ctx.changed("library")
    return {"id": f"{source.user}/{source.config}/{os.path.basename(target)}", "name": new_name}


def delete(ctx, ident: str) -> dict:
    tool, data, root, backups = _save_paths(ctx)
    _refuse_while_running(ctx, "удалить сохранение")
    with _saves_exclusive():
        c = _find_container(tool, root, ident)
        try:
            moved = tool.delete(c, backups)
        except OSError as err:
            raise ApiError(f"Сохранение не перемещено: {_os_error(err)}", status=500) from None
    ctx.changed("library")
    return {"name": c.name or c.folder, "moved_to": os.path.relpath(moved, data)}


def view_blob(ctx, ident: str, index: int) -> dict:
    """The read-only viewer: what the bytes are, the first 4 KiB as hex and the readable strings."""
    tool, _data, root, _backups = _save_paths(ctx)
    c = _find_container(tool, root, ident)
    blob = _find_blob(c, index)
    try:
        with open(blob.path, "rb") as f:
            data = f.read(VIEW_LIMIT)
            whole = not f.read(1)
    except OSError as err:
        raise ApiError(f"Блок не читается: {_os_error(err)}", status=500) from None
    info = tool.describe(data)
    info["size"] = os.path.getsize(blob.path)
    fields = {key: info.get(key) for key in ("version", "asav_kind", "mode", "payload_offset", "time", "title", "slot")
              if key in info}
    return {"container": c.name or c.folder, "blob": blob.name, "index": blob.index, "size": info["size"],
            "kind": info["kind"], "packed": info["packed"], "entropy": info["entropy"],
            "payload_entropy": info.get("payload_entropy"), "fields": fields, "explanation": explain(info),
            "hexdump": tool.hexdump(data, 4096), "strings": tool.strings(data[:DESCRIBE_PREFIX], 6, 200),
            "whole": whole, "editable": False}


def _download_name(text: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", text).strip(" .") or "blob"
    return cleaned[:120]


def export_blob(ctx, ident: str, index: int) -> dict:
    tool, _data, root, _backups = _save_paths(ctx)
    _refuse_while_running(ctx, "экспортировать блок сохранения")
    c = _find_container(tool, root, ident)
    blob = _find_blob(c, index)
    target = ctx.pick_file("Куда сохранить блок сохранения", os.path.expanduser("~"),
                           (("Блок сохранения", "*.bin"), ("Все файлы", "*.*")), save=True,
                           name=_download_name(f"{c.name or c.folder}-{blob.name}.bin"))
    if not target:
        return {"cancelled": True}
    if _inside(target, root):
        raise ApiError("Выберите место вне папки сохранений: туда лаунчер не пишет.")
    _refuse_while_running(ctx, "экспортировать блок сохранения")
    try:
        tool.export_blob(blob, target)
    except OSError as err:
        raise ApiError(f"Блок не сохранён: {_os_error(err)}", status=500) from None
    return {"saved": target, "size": blob.size}


def import_blob(ctx, ident: str, index: int) -> dict:
    tool, _data, root, backups = _save_paths(ctx)
    _refuse_while_running(ctx, "импортировать блок сохранения")
    c = _find_container(tool, root, ident)
    blob = _find_blob(c, index)
    source = ctx.pick_file(f"Файл для блока «{blob.name}»", os.path.expanduser("~"),
                           (("Блок сохранения", "*.bin"), ("Все файлы", "*.*")))
    if not source:
        return {"cancelled": True}
    try:
        size = os.path.getsize(source)
    except OSError as err:
        raise ApiError(f"Файл не читается: {_os_error(err)}", status=400) from None
    if size > IMPORT_LIMIT:
        raise ApiError("Файл больше 256 МБ: это не блок сохранения.")
    _refuse_while_running(ctx, "импортировать блок сохранения")
    with _saves_exclusive():
        c = _find_container(tool, root, ident)
        blob = _find_blob(c, index)
        old_size = blob.size
        try:
            number, saved = tool.import_blob(root, backups, c, blob, source)
        except tool.SaveError as err:
            raise ApiError(_save_error(err), status=409) from None
        except OSError as err:
            raise ApiError(f"Блок не заменён: {_os_error(err)}", status=500) from None
    ctx.changed("library")
    return {"version": number, "backup": os.path.basename(saved), "size": size, "size_changed": size != old_size}


# ---------------------------------------------------------------- routes

def routes(ctx) -> dict:
    """(METHOD, "/api/library/<action>") -> handler(body: dict) -> dict. GET handlers get the query as the dict."""

    def mods_enable(body):
        return {"mod": set_mod_enabled(ctx, common.arg_str(body, "folder", max_len=255),
                                       common.arg_bool(body, "enabled"))}

    def mods_open(body):
        name = common.arg_str(body, "folder", "", max_len=255)
        folder = mods_folder(ctx)
        if name:
            if name not in _mod_folders(folder):
                raise ApiError("Такого мода нет в списке: обновите страницу.", status=404)
            return ctx.open_folder(os.path.join(folder, name))
        return ctx.open_folder(folder)

    def mods_guide(query):
        return read_doc(ctx, common.arg_choice(query, "doc", tuple(DOCS), "lua"))

    def saves_backup(body):
        return start_backup(ctx, common.arg_str(body, "id", "", max_len=600))

    def saves_restore(body):
        name = common.arg_str(body, "name", max_len=260)
        if body.get("confirm") is not True:
            raise ApiError("Восстановление нужно подтвердить: текущие такие же сохранения будут заменены.")
        return start_restore(ctx, name)

    def saves_duplicate(body):
        return duplicate(ctx, common.arg_str(body, "id", max_len=600), common.arg_str(body, "name", max_len=300))

    def saves_delete(body):
        ident = common.arg_str(body, "id", max_len=600)
        if body.get("confirm") is not True:
            raise ApiError("Удаление нужно подтвердить.")
        return delete(ctx, ident)

    def saves_blob(query):
        return view_blob(ctx, common.arg_str(query, "id", max_len=600), common.arg_int(query, "index", lo=0, hi=9999))

    def saves_export(body):
        return export_blob(ctx, common.arg_str(body, "id", max_len=600), common.arg_int(body, "index", lo=0, hi=9999))

    def saves_import(body):
        ident = common.arg_str(body, "id", max_len=600)
        index = common.arg_int(body, "index", lo=0, hi=9999)
        if body.get("confirm") is not True:
            raise ApiError("Замену блока нужно подтвердить.")
        return import_blob(ctx, ident, index)

    def saves_open(body):
        _tool_module, _data, root, backups = _save_paths(ctx)
        if common.arg_choice(body, "what", ("backups", "saves"), "backups") == "saves":
            if not os.path.isdir(root):
                raise ApiError("Папки сохранений ещё нет: она появится, когда игра сохранится в первый раз.",
                               status=404)
            return ctx.open_folder(root)
        return ctx.open_folder(backups)

    def status(_query):
        return running_answer(running_reason(ctx))

    return {
        ("GET", "/api/library/status"): status,
        ("GET", "/api/library/mods/list"): lambda _query: survey(ctx),
        ("GET", "/api/library/mods/check"): lambda _query: check_mods(ctx),
        ("GET", "/api/library/mods/guide"): mods_guide,
        ("POST", "/api/library/mods/enable"): mods_enable,
        ("POST", "/api/library/mods/open"): mods_open,
        ("GET", "/api/library/saves/list"): lambda _query: list_saves(ctx),
        ("GET", "/api/library/saves/blob"): saves_blob,
        ("POST", "/api/library/saves/backup"): saves_backup,
        ("POST", "/api/library/saves/restore"): saves_restore,
        ("POST", "/api/library/saves/duplicate"): saves_duplicate,
        ("POST", "/api/library/saves/delete"): saves_delete,
        ("POST", "/api/library/saves/export"): saves_export,
        ("POST", "/api/library/saves/import"): saves_import,
        ("POST", "/api/library/saves/open"): saves_open,
    }


def state(ctx) -> dict:
    """This module's part of GET /api/state (under "library"): the folders, the mod counts and whether the game runs.
    Cheap: small manifests and one status file, no save scan."""
    out: dict = {"mods_dir": None, "data_dir": None, "game_running": False, "mods": None}
    try:
        out.update(running_answer(running_reason(ctx)))
        out["data_dir"] = os.path.abspath(ctx.data_root())
        out["mods_dir"] = mods_folder(ctx)
        counts = survey(ctx)["counts"]
        out["mods"] = {key: counts[key] for key in ("total", "enabled", "conflicts", "broken")}
    except ApiError as err:
        out["error"] = err.message
    return out
