"""VICTORA Engine Launcher backend: graphics options, performance profiles and the play command line (owner: GRAPHICS).

What the player chooses on the "Графика" page and how it reaches the runtime. Everything goes through
scripts/play-d3d12.ps1 as explicit switches (never -Preset): the console, DLSS or the plain stretch, the title's own
graphics set and single keys of its settings.xml (-TitleSet), the runtime's lighting stand-in and other LEONIDA_*
values (-MoreText), the frame cap, sharpening and the diagnostics.

    OPTIONS             the schema as data: every option with its group, label, hint, kind (choice | toggle | slider |
                        info | unavailable), values or range, default, and how it reaches the runtime ("applies")
    PROFILES            whole option sets: performance, lite, balanced, quality, rtx3060 and "custom"
    environment(ctx)    what this PC and checkout have (the card, RAM, NVIDIA's DLSS files, the builds, AMD's files,
                        the runtime's switches in d3d12/docs/switches.md): availability is computed from it
    play_command(ctx, prepare_only=False) -> argv     the runner's command (cross-module, CONTRACT.md)
    describe(ctx) -> dict                             what the options chosen mean (cross-module, CONTRACT.md)

Stored in <settings>/config.json as {"version", "profile", "options", "custom", "per_profile_overrides"}: choosing a
profile sets all its options; changing a profile option makes the profile "custom" (its values are remembered), except
the variants a profile offers itself (the RTX 3060 profile's frame cap of 20, 30 or none), which are kept per profile.
The diagnostics (full log, capture, measuring, memory check, build) are not part of a profile.

-MoreText is one switch: a module that has LEONIDA_* values of its own (controls: mouse and key remapping) exposes
more_text(ctx) -> {"LEONIDA_X": "value"} and play_command merges it in (MORE_TEXT_HOOKS lists the names looked for).

The last measured scene numbers of each profile come from the runner's history when it names the profile, and from
this module's own note: a thread reads the bus's last "run" and "status" events (it never subscribes, so the server's
idle check is not held up) and keeps the scene's numbers of each run that reached the scene ("config-runs.json").
"""
from __future__ import annotations

import copy
import importlib.util
import math
import os
import re
import sys
import threading
import time
import traceback
import weakref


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

STORE = "config"            # <settings>/config.json
RUNS_STORE = "config-runs"  # <settings>/config-runs.json: the last measured run of each profile
# The format of config.json: 1 until 2026-12-06; 2 adds the RTX-optimized profile (a start through the script's
# -Preset), the cutscene cap and three picture options. A version 1 file reads as it is (every new option takes its
# default); install.py's migration copies it to a backup folder before it is written as version 2.
VERSION = 2
# The presets of scripts/play-d3d12.ps1 a profile may start through (its ValidateSet is checked at run time).
PRESETS = ("rtx3060-next",)
MEASURED_SCENE_S = 20       # a run counts as a profile's measurement after this many seconds of the scene

# ---------------------------------------------------------------- what the runtime is (scripts and their files)

# Rendered lines over output lines of each DLSS mode: $dlssScale of d3d12/scripts/play-nvidia.ps1.
DLSS_SCALE = {"quality": 0.6667, "balanced": 0.6, "performance": 0.5}
SERIES_S_OUTPUT = (1920, 1080)
SERIES_S_RENDER = (1280, 720)       # the title's own size on Series S: it renders that and nothing else
SERIES_X_OUTPUT = (2560, 1440)      # the title's own upscaler at 1440 lines or fewer (LEONIDA_OUTPUT)
SERIES_X_DLSS_OUTPUT = (3840, 2160)  # with -Dlss on Series X the script leaves the title's 4K output
SERIES_X_LOWEST = 1080              # -Lowest of the title's dynamic resolution (the script's own default)
# -Stable's commit cushion on a PC under 48 GB of RAM (play-nvidia.ps1), in MiB.
CUSHION_MB = {"series-s": 30720, "series-x": 38912}
BIG_RAM_GB = 48
# Free commit a start takes (the core's NEED_COMMIT_GB, from d3d12/scripts/start-checks.ps1).
NEED_COMMIT_GB = {"series-s": 27, "series-x": 34}

# The title's own graphics sets (-TitleGraphics): the values they write for the keys this page offers one by one
# ($titleSets of play-nvidia.ps1). A key a set does not name takes the first file's value (unknown here).
TITLE_SETS: dict = {
    "performance": {"lodScale": 0.6, "grassLod": 0.3, "ssroSampleCount": 0, "shadowParticleShadows": False,
                    "vehicleHDCount": 0, "motionBlur": False},
    "balanced": {"lodScale": 0.8, "grassLod": 0.6, "ssroSampleCount": 2, "shadowParticleShadows": True,
                 "vehicleHDCount": 1, "motionBlur": False},
    "quality": {"lodScale": 1.0, "grassLod": 1.0, "ssroSampleCount": 2, "shadowParticleShadows": True,
                "vehicleHDCount": 2, "motionBlur": False},
    "lite": {"lodScale": 0.8, "grassLod": 0.6, "ssroSampleCount": 0, "shadowParticleShadows": False,
             "shadowLongShadows": False, "waterReflectionSSR": False, "vehicleHDCount": 1, "motionBlur": False,
             "waterReflectionRes": "256x128"},
}
# The water's planar reflection (waterReflectionResX/Y, one option here): the title's file has 512x256 (READ IN CODE,
# scripts/play-d3d12.ps1 rtx3060-next notes), the lite set writes 256x128, rtx3060-next 1024x512.
WATER_RES = ("256x128", "512x256", "1024x512")
TITLE_SET_NAMES = {"performance": "Производительность", "lite": "Лёгкая", "balanced": "Баланс", "quality": "Качество",
                   "original": "исходный файл игры", "keep": "файл игры как есть"}
# anisotropicFiltering of every named set ($titleSets of play-nvidia.ps1): "Как в наборе" passes no -Anisotropy, and a
# chosen value equal to this is not passed either (the set writes it).
SET_ANISOTROPY = 16

# The runtime's switches of the "Экспериментальные ускорения" group: shown only once d3d12/docs/switches.md lists
# them (they are being built while this is written; off unless set).
EXPERIMENTAL = (("exp_send_thread", "LEONIDA_SEND_THREAD"), ("exp_prelude_aside", "LEONIDA_PRELUDE_ASIDE"),
                ("exp_bar_pool", "LEONIDA_BAR_POOL"), ("exp_cast_quick", "LEONIDA_CAST_QUICK"))
# What each of them does, in the page's words (label, hint); the switch's own name stays in "Передаётся как".
EXPERIMENTAL_WORDS = {
    "LEONIDA_SEND_THREAD": (
        "Отдельный поток отправки команд",
        "Готовые списки команд и сигналы отдаёт видеокарте свой поток, а поток, который готовит кадр, сразу берётся "
        "за следующий."),
    "LEONIDA_PRELUDE_ASIDE": (
        "Подготовка списков в отдельном потоке",
        "Начало каждого списка команд (перенос изменённой памяти игры в её копии на видеокарте) записывает отдельный "
        "поток, а не поток, который готовит кадр."),
    "LEONIDA_BAR_POOL": (
        "Видеопамять для загрузки мира заранее",
        "Пока идут заставки, рантайм заранее выделяет блоки видеопамяти под окна памяти игры, и кадр, в котором "
        "загружается мир, короче. Выделяемую память он при этом занимает раньше."),
    "LEONIDA_CAST_QUICK": (
        "Быстрая проверка форматов текстур",
        "При привязке таблиц текстур полная проверка конфликтов форматов идёт только там, где конфликт возможен: ответ "
        "тот же, работы у потоков записи меньше."),
}

# The names a module's function of LEONIDA_* values for -MoreText may have (controls: mouse, prompts, key remapping).
MORE_TEXT_HOOKS = ("more_text", "more_env", "runtime_env", "launch_env", "play_env")
MORE_NAME = re.compile(r"LEONIDA_[A-Z0-9_]{1,64}")

# ---------------------------------------------------------------- the schema

GROUPS = [
    {"id": "screen", "title": "Экран", "icon": "monitor",
     "description": "Профиль консоли задаёт разрешение вывода; окно или весь монитор."},
    {"id": "scaling", "title": "Масштабирование и сглаживание", "icon": "layers",
     "description": "Кто доводит картинку игры до разрешения вывода и чем она сглажена."},
    {"id": "quality", "title": "Качество игры", "icon": "image",
     "description": "Собственный файл настроек игры: скрипт записывает его перед каждым запуском."},
    {"id": "lighting", "title": "Освещение", "icon": "sun",
     "description": "Без трассировки лучей рантайм сам оценивает отражённый свет: здесь его пределы."},
    {"id": "rt", "title": "Трассировка лучей", "icon": "sparkles",
     "description": "Собственная трассировка лучей игры. Очень тяжело для этого порта."},
    {"id": "frames", "title": "Кадры", "icon": "gauge",
     "description": "Ограничение и подача кадров. FPS всегда считается по кадрам, которые нарисовала игра."},
    {"id": "experimental", "title": "Экспериментальные ускорения", "icon": "bolt",
     "description": "Переключатели рантайма, которые сейчас измеряются. Все выключены по умолчанию."},
    {"id": "unavailable", "title": "Недоступно в этой сборке", "icon": "lock",
     "description": "Чего у рантайма нет или что не работает на этом ПК, и почему."},
    {"id": "diag", "title": "Диагностика", "icon": "terminal",
     "description": "Не входят в профили: журнал, снимки, замеры и проверки перед стартом."},
]

_EXPERIMENTAL_HINT = "Ускорение рантайма, которое сейчас измеряется. Выключено по умолчанию; включайте по одному."


def _num_text(value, comma: bool = False) -> str:
    """A number as the scripts take it: 0.4 -> "0.4", 1.0 -> "1", -0.5 -> "-0.5" (with comma: "0,4")."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int) or (isinstance(value, float) and float(value).is_integer()):
        text = str(int(value))
    else:
        text = f"{value:.4f}".rstrip("0").rstrip(".")
    if comma:
        text = text.replace(".", ",").replace("-", "−")
    return text


def _opt(id, group, label, hint, kind, default=None, applies="", values=None, lo=None, hi=None, step=None,
         profile=True, **extra) -> dict:
    option = {"id": id, "group": group, "label": label, "hint": hint, "kind": kind, "default": default,
              "applies": applies, "profile": profile, "experimental": False, "danger": False, "feature": False,
              "control": None, "title_key": None, "env": None, "runtime_default": None}
    if values is not None:
        option["values"] = [{"value": v[0], "label": v[1], "hint": v[2] if len(v) > 2 else None} for v in values]
    if kind == "slider":
        option.update({"min": lo, "max": hi, "step": step})
    option.update(extra)
    return option


def _set_values(numbers: list) -> list:
    """The values of a title key: "set" (what the chosen set writes) and the numbers."""
    return [("set", "Как в наборе")] + [(n, _num_text(n, comma=True)) for n in numbers]


_ONOFF = [("set", "Как в наборе"), (True, "Вкл."), (False, "Выкл.")]
_NOT_MEASURED = " Стоимость на этом ПК ещё не измерена."

OPTIONS: list = [
    # ---- screen
    _opt("console", "screen", "Профиль консоли",
         "Series S: игра рисует 1280×720, вывод 1920×1080, нужно около 27 ГБ свободной выделяемой памяти (ОЗУ плюс "
         "файл подкачки, в Windows — commit). Series X: вывод 2560×1440 и намного тяжелее — около 34 ГБ.",
         "choice", "series-s", "-SeriesS | -SeriesX", [("series-s", "Series S"), ("series-x", "Series X")],
         control="segmented"),
    _opt("output_resolution", "screen", "Разрешение вывода",
         "Его задаёт профиль консоли: списка разрешений у рантайма нет.", "info", applies="профиль консоли"),
    _opt("fullscreen", "screen", "Во весь экран",
         "Окно без рамки поверх всего монитора (Alt+Enter переключает в игре). Рантайм рисует в разрешении монитора "
         "и сам масштабирует картинку бикубическим фильтром, интерфейс — со своей плоскости 4K.",
         "toggle", True, "-Fullscreen"),
    _opt("present_scale", "screen", "Заполнение экрана",
         "«С полосами» сохраняет 16:9 и добавляет чёрные поля, если окно другой формы; «Растянуть» заполняет всё.",
         "choice", "fit", "-PresentScale fit | stretch", [("fit", "С полосами 16:9"), ("stretch", "Растянуть")],
         control="segmented"),
    # ---- scaling and anti-aliasing
    _opt("upscaler", "scaling", "Масштабирование",
         "DLSS — единственное сглаживание: игра рисует кадр со смещением и оставляет сглаживание апскейлеру. Без "
         "DLSS картинка просто растягивается: ступенчатые края, точечные волосы.",
         "choice", "dlss", "-Dlss <режим> | -NoDlss",
         [("dlss", "DLSS"), ("stretch", "Без сглаживания (растяжение)"), ("title", "Апскейлер игры")],
         control="segmented"),
    _opt("dlss_mode", "scaling", "Режим DLSS",
         "На Series S только «Качество»: игра рисует ровно 1280×720. «Баланс» и «Производительность» — только с "
         "Series X.",
         "choice", "quality", "-Dlss quality | balanced | performance",
         [("quality", "Качество"), ("balanced", "Баланс"), ("performance", "Производительность")],
         control="segmented"),
    _opt("render_resolution", "scaling", "Разрешение рендера", "Сколько точек рисует игра до масштабирования.",
         "info", applies="профиль консоли и режим DLSS"),
    _opt("render_scale", "scaling", "Масштаб рендера",
         "Доля строк вывода, которую рисует игра. На Series S всегда 0,667; на Series X следует режиму DLSS.",
         "info", applies="профиль консоли и режим DLSS"),
    _opt("antialiasing", "scaling", "Сглаживание",
         "Следует за масштабированием: отдельной настройки нет.", "info", applies="масштабирование"),
    _opt("dynamic_resolution", "scaling", "Динамическое разрешение",
         "Series X с апскейлером игры: она рисует от 1080 до 1440 строк в зависимости от времени кадра. Выключено — "
         "всегда 1440 строк.",
         "toggle", True, "-Lowest 1080 | -Resolution 1440"),
    _opt("sharpen", "scaling", "Резкость",
         "Контрастная резкость в компоновщике рантайма. 0,4 подходит DLSS, 0,2 — растяжению, 0 выключает.",
         "slider", 0.4, "-Sharpen", lo=0.0, hi=1.0, step=0.05),
    # ---- the title's own graphics
    _opt("title_graphics", "quality", "Набор настроек игры",
         "Скрипт записывает набор в settings.xml игры перед запуском (первый файл остаётся как settings.xml.original). "
         "Время кадра здесь следует за числом отрисовок, поэтому лёгкие наборы — главный рычаг.",
         "choice", "balanced", "-TitleGraphics",
         [("performance", "Производительность", "Короче дальность, меньше травы, без затенения в углах"),
          ("lite", "Лёгкая", "Дальности «Баланса» без части теней, затенения и отражений воды"),
          ("balanced", "Баланс", "Затенение в углах, тени частиц, дальность 0,8"),
          ("quality", "Качество", "Дальности и затенение как на консоли"),
          ("original", "Исходный файл игры",
           "Вернуть первый файл настроек; поверх пишутся только ключи, выбранные ниже не «Как в наборе»"),
          ("keep", "Не трогать файл",
           "Оставить файл игры как есть; пишутся только ключи, выбранные ниже не «Как в наборе»")],
         control="select"),
    _opt("anisotropy", "quality", "Анизотропная фильтрация",
         "Чёткость текстур под углом (anisotropicFiltering в файле настроек игры). «Как в наборе»: каждый набор пишет "
         "16×, а «Исходный файл» и «Не трогать файл» оставляют значение файла. 0 записывает в файл ноль: скрипт "
         "запуска называет это собственной фильтрацией игры.",
         "choice", "set", "-Anisotropy (только когда значение отличается от набора)",
         [("set", "Как в наборе"), (0, "0"), (2, "2×"), (4, "4×"), (8, "8×"), (16, "16×")],
         control="select"),
    _opt("lod_scale", "quality", "Дальность прорисовки",
         "lodScale, от 0,3 до 1,0. Меньше — меньше отрисовок на кадр." + _NOT_MEASURED,
         "choice", "set", "-TitleSet lodScale", _set_values([0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0]),
         title_key="lodScale", experimental=True, control="select"),
    _opt("grass_lod", "quality", "Трава", "grassLod, от 0 до 1: дальность и густота травы." + _NOT_MEASURED,
         "choice", "set", "-TitleSet grassLod", _set_values([0.0, 0.2, 0.3, 0.4, 0.6, 0.8, 1.0]),
         title_key="grassLod", experimental=True, control="select"),
    _opt("ssro_samples", "quality", "Затенение в углах",
         "ssroSampleCount: экранное затенение в углах и щелях, 0 — выключено." + _NOT_MEASURED,
         "choice", "set", "-TitleSet ssroSampleCount", [("set", "Как в наборе"), (0, "Выкл."), (1, "1"), (2, "2")],
         title_key="ssroSampleCount", experimental=True, control="select"),
    _opt("particle_shadows", "quality", "Тени от частиц", "shadowParticleShadows: тени дыма, пыли и искр." +
         _NOT_MEASURED, "choice", "set", "-TitleSet shadowParticleShadows", _ONOFF,
         title_key="shadowParticleShadows", experimental=True, control="select"),
    _opt("long_shadows", "quality", "Длинные тени", "shadowLongShadows: дальние тени от низкого солнца." +
         _NOT_MEASURED, "choice", "set", "-TitleSet shadowLongShadows", _ONOFF,
         title_key="shadowLongShadows", experimental=True, control="select"),
    _opt("water_ssr", "quality", "Отражения на воде", "waterReflectionSSR: экранные отражения на воде." +
         _NOT_MEASURED, "choice", "set", "-TitleSet waterReflectionSSR", _ONOFF,
         title_key="waterReflectionSSR", experimental=True, control="select"),
    _opt("mip_bias", "quality", "Смещение mip",
         "manualMipBias, от −1 до 0,5: меньше — текстуры резче, но мерцают; больше — мягче. Не измерено.",
         "choice", "set", "-TitleSet manualMipBias", _set_values([-1.0, -0.5, -0.25, 0.0, 0.25, 0.5]),
         title_key="manualMipBias", experimental=True, control="select"),
    _opt("water_reflection", "quality", "Разрешение отражения на воде",
         "waterReflectionResX/Y: плоское отражение воды. Лодки, причалы и берег в воде резче; растут пиксели этого "
         "прохода, а не число отрисовок. В файле игры 512×256, набор «Лёгкая» пишет 256×128." + _NOT_MEASURED,
         "choice", "set", "-TitleSet waterReflectionResX;waterReflectionResY",
         [("set", "Как в наборе"), ("256x128", "256×128"), ("512x256", "512×256"), ("1024x512", "1024×512")],
         experimental=True, control="select"),
    _opt("sampler_min_aniso", "quality", "Анизотропия сэмплеров рантайма",
         "Трилинейные сэмплеры игры рантайм делает анизотропными (дороги, земля и стены под углом чётче); точечные, "
         "сравнения и экранные проходы не трогает. Это не замена «Анизотропной фильтрации» игры: та просит, а "
         "сэмплер, описанный игрой как трилинейный, остаётся трилинейным (sampler.rs)." + _NOT_MEASURED,
         "choice", 0, "-MoreText LEONIDA_SAMPLER_MIN_ANISO",
         [(0, "Как просит игра"), (4, "4×"), (8, "8×"), (16, "16×")],
         env="LEONIDA_SAMPLER_MIN_ANISO", runtime_default=0, experimental=True, control="select"),
    _opt("shadow_bilinear", "quality", "Сглаженные края теней",
         "Точечные сэмплеры сравнения в тенях рантайм делает билинейными: ступеньки по краю тени мягче (sampler.rs)."
         + _NOT_MEASURED, "toggle", False, "-MoreText LEONIDA_SHADOW_BILINEAR=1", env="LEONIDA_SHADOW_BILINEAR",
         runtime_default=False, experimental=True),
    _opt("vehicle_hd", "quality", "Машины в высокой детализации",
         "vehicleHDCount, от 0 до 2: сколько машин рядом рисуются подробно." + _NOT_MEASURED,
         "choice", "set", "-TitleSet vehicleHDCount", [("set", "Как в наборе"), (0, "0"), (1, "1"), (2, "2")],
         title_key="vehicleHDCount", experimental=True, control="select"),
    _opt("motion_blur", "quality", "Размытие в движении",
         "Собственное размытие игры. При нынешней частоте кадров его мазки вдвое длиннее, чем на 30, и рвутся "
         "блоками на поворотах камеры.",
         "toggle", False, "-MotionBlur и motionBlur=true в файле игры"),
    # ---- the lighting stand-in (ray tracing off)
    _opt("ambient", "lighting", "Сила рассеянного света",
         "Доля оценки отражённого света, которую рантайм добавляет к картинке. По умолчанию 0,8.",
         "slider", 0.8, "-MoreText LEONIDA_AMBIENT", lo=0.5, hi=1.2, step=0.05,
         env="LEONIDA_AMBIENT", runtime_default=0.8),
    _opt("ambient_floor", "lighting", "Подсветка тёмных помещений",
         "Наименьший рассеянный свет: тёплая подсветка, затенённая в углах. 0 — выключена (по умолчанию).",
         "slider", 0.0, "-MoreText LEONIDA_AMBIENT_FLOOR", lo=0.0, hi=0.6, step=0.05,
         env="LEONIDA_AMBIENT_FLOOR", runtime_default=0.0),
    _opt("ambient_air", "lighting", "Предел свечения дымки",
         "Во сколько раз дымка и туман могут быть ярче света вокруг. По умолчанию 1,5.",
         "slider", 1.5, "-MoreText LEONIDA_AMBIENT_AIR", lo=1.0, hi=3.0, step=0.1,
         env="LEONIDA_AMBIENT_AIR", runtime_default=1.5),
    _opt("reflect_most", "lighting", "Предел яркости отражений",
         "Без лучей глянец отражает небо: этот предел возвращает дереву и глазам их цвет. По умолчанию 0,5.",
         "slider", 0.5, "-MoreText LEONIDA_REFLECT_MOST", lo=0.3, hi=1.0, step=0.05,
         env="LEONIDA_REFLECT_MOST", runtime_default=0.5),
    # ---- ray tracing
    _opt("ray_tracing", "rt", "Трассировка лучей",
         "Собственная трассировка лучей игры. На RTX 4060 Ti с ней было от 3 до 7 кадров/с, до 4 ГБ видеопамяти "
         "дополнительно и несколько минут первой сборки шейдеров. Без неё рантайм сам оценивает отражённый свет.",
         "toggle", False, "-RayTracing", danger=True),
    # ---- frames
    _opt("fps_cap", "frames", "Ограничение кадров",
         "Игра показывает не больше выбранного числа кадров в секунду. 30 — цель, 20 — самая ровная подача на этом "
         "ПК. Медленный кадр ограничение не ускоряет.",
         "choice", 30, "-FpsCap",
         [(0, "Нет"), (20, "20"), (24, "24"), (25, "25"), (30, "30"), (40, "40"), (60, "60")], control="segmented"),
    _opt("cutscene_cap", "frames", "Ограничение кадров в роликах",
         "Свой предел, пока игра показывает ролик: рантайм узнаёт ролик по чёрным полосам кадра (letterbox.rs) и "
         "держит этот темп до их конца (frame.rs). «Как в игре» — тот же предел, что выше. Play-VIctory.cmd "
         "владельца ставит 25.",
         "choice", 0, "-MoreText LEONIDA_FPS_CAP_CUTSCENE",
         [(0, "Как в игре"), (20, "20"), (24, "24"), (25, "25"), (30, "30")], control="segmented",
         env="LEONIDA_FPS_CAP_CUTSCENE", runtime_default=0),
    _opt("vsync", "frames", "Синхронизация с экраном",
         "Рантайм показывает кадр на следующем обновлении экрана; отдельной настройки VSync нет.", "info",
         applies="LEONIDA_TEARING"),
    _opt("tearing", "frames", "Показывать кадр сразу (tearing)",
         "Кадр выводится, не дожидаясь обновления экрана: для мониторов с G-SYNC или FreeSync. На обычном экране "
         "будут разрывы.",
         "toggle", False, "-MoreText LEONIDA_TEARING=1", env="LEONIDA_TEARING", experimental=True),
    _opt("dlss_fg", "frames", "Генерация кадров DLSS",
         "Достраивает промежуточные кадры. Они не считаются FPS игры: лаунчер всегда показывает нарисованные кадры.",
         "toggle", False, "-FrameGen 2", feature=True),
    _opt("fsr_fg", "frames", "Генерация кадров FSR 3",
         "Генерация кадров AMD для карт без генерации DLSS. Сгенерированные кадры не считаются FPS игры.",
         "toggle", False, "-FsrFrameGen", feature=True),
    # ---- what the runtime does not have (always unavailable)
    _opt("hdr", "unavailable", "HDR", "", "unavailable", applies="—", feature=True,
         reason="рантайм выводит только SDR"),
    _opt("fsr", "unavailable", "FSR (апскейлер игры)", "", "unavailable", applies="—", feature=True,
         reason="переведённые шейдеры FidelityFX игры занимают около 150 мс на кадр на ПК-видеокарте"),
    _opt("exclusive_fullscreen", "unavailable", "Исключительный полноэкранный режим", "", "unavailable",
         applies="—", feature=True, reason="есть только окно без рамки во весь экран («Во весь экран»)"),
    _opt("resolution_list", "unavailable", "Выбор разрешения", "", "unavailable", applies="—", feature=True,
         reason="разрешение вывода задаёт профиль консоли: Series S — 1920×1080, Series X — 2560×1440"),
    # ---- diagnostics (not part of a profile)
    _opt("full_log", "diag", "Полный журнал",
         "Весь журнал рантайма вместо короткого: мегабайты текста, которые пишут потоки отрисовки.",
         "toggle", False, "-Log вместо -QuietLog", profile=False),
    _opt("capture", "diag", "Снимок кадра по F9",
         "F9 в игре сохраняет кадр и все нарисованные им картинки в %LOCALAPPDATA%\\Leonida\\captures.",
         "toggle", False, "-Capture", profile=False),
    _opt("measure", "diag", "Замер ПК во время игры",
         "Примерно раз в две секунды пишет загрузку ядер, видеокарты, памяти и диска в папку рядом с журналом.",
         "toggle", False, "-Measure", profile=False),
    _opt("precompile", "diag", "Подготовка шейдеров перед стартом",
         "Все шейдеры переводятся заранее, чтобы мир не появлялся недорисованным: минуты в первый раз, секунды потом.",
         "toggle", True, "без -NoPrecompile", profile=False),
    _opt("skip_memory_check", "diag", "Пропустить проверку памяти",
         "Запускать, даже если проверка находит мало выделяемой памяти, ОЗУ или видеопамяти. Два запуска без памяти "
         "закончились ошибкой в компиляторе шейдеров NVIDIA.",
         "toggle", False, "-SkipMemoryCheck", profile=False),
    _opt("build_play", "diag", "Сборка play",
         "Тот же код, оптимизированный между модулями (thin LTO), из d3d12\\target\\play.",
         "toggle", False, "-Build play", profile=False),
]
for _id, _name in EXPERIMENTAL:
    _label, _what = EXPERIMENTAL_WORDS.get(_name, (_name, ""))
    OPTIONS.append(_opt(_id, "experimental", _label, (_what + " " + _EXPERIMENTAL_HINT).strip(), "toggle", False,
                        f"-MoreText {_name}=1", env=_name, experimental=True, switch=_name))
OPTIONS_BY_ID = {option["id"]: option for option in OPTIONS}
SETTABLE = [o["id"] for o in OPTIONS if o["kind"] in ("choice", "toggle", "slider")]
PROFILE_KEYS = [i for i in SETTABLE if OPTIONS_BY_ID[i]["profile"]]
DIAG_KEYS = [i for i in SETTABLE if not OPTIONS_BY_ID[i]["profile"]]
TITLE_KEY_OPTIONS = [o["id"] for o in OPTIONS if o["title_key"]]
LIGHTING = [o["id"] for o in OPTIONS if o["group"] == "lighting"]
# The other options that reach the runtime as one LEONIDA_* value (passed only when it differs from the runtime's own).
ENV_OPTIONS = ("sampler_min_aniso", "shadow_bilinear", "cutscene_cap")

# ---------------------------------------------------------------- the profiles

PROFILES: list = [
    {"id": "performance", "name": "Производительность",
     "description": "Самые короткие дальности прорисовки и меньше всего травы из наборов игры. На этот рычаг указывают "
                    "замеры: время видеокарты следует за числом отрисовок. С «Лёгкой графикой» его ещё не сравнивали.",
     "sets": {"title_graphics": "performance"},
     "reference": {"date": "2026-12-01",
                   "text": "Справочно: замер 01.12.2026 на RTX 3060 12 ГБ и Ryzen 7 5700X, во весь экран 2560×1440 — "
                           "устойчивая часть сцены: 21,4 кадра/с в среднем, медиана кадра 43 мс; 1 % худших кадров "
                           "всей сцены — 7,5 кадра/с."}},
    {"id": "lite", "name": "Лёгкая графика",
     "description": "Дальности «Баланса», но без части теней, затенения в углах и экранных отражений воды.",
     "sets": {"title_graphics": "lite"}},
    {"id": "balanced", "name": "Баланс",
     "description": "Средний набор игры: затенение в углах, тени частиц, дальность прорисовки 0,8.",
     "sets": {"title_graphics": "balanced"}},
    {"id": "quality", "name": "Качество",
     "description": "Дальности и затенение как на консоли. Самый тяжёлый набор.",
     "sets": {"title_graphics": "quality"}},
    {"id": "ultra", "name": "Ультра",
     "description": "Набор игры «Качество» и то, что рантайм добавляет к чёткости: анизотропия сэмплеров 16×, "
                    "сглаженные края теней, отражение воды 1024×512, смещение mip −0,5. Самый тяжёлый профиль; его "
                    "цена на этом ПК не измерена.",
     "sets": {"title_graphics": "quality", "sampler_min_aniso": 16, "shadow_bilinear": True,
              "water_reflection": "1024x512", "mip_bias": -0.5}},
    {"id": "rtx3060", "name": "RTX 3060 12 GB",
     "description": "Как -Preset rtx3060-12gb скриптов запуска (набор «Баланс», DLSS «Качество», резкость 0,4, до 30 "
                    "кадров/с), плюс во весь экран. Ограничение — 30, 20 для самой ровной подачи или без него.",
     "sets": {"title_graphics": "balanced", "fullscreen": True, "present_scale": "fit"},
     "card": "RTX 3060", "card_vram_gb": 11, "variants": {"fps_cap": [20, 30, 0]}},
    {"id": "rtx3060-next", "name": "RTX-оптимизированный (rtx3060-next)",
     "description": "Ровно то, что запускает Play-VIctory.cmd: -Preset rtx3060-next, 40 кадров/с в игре и 25 в "
                    "роликах, во весь экран с полосами, сборка play. Пресет сам задаёт Series S, DLSS «Качество», "
                    "набор «Баланс», резкость 0,4 и кандидатов для RTX 3060 12 ГБ (список читается из скрипта).",
     "preset": "rtx3060-next", "build": "play",
     "sets": {"title_graphics": "balanced", "fps_cap": 40, "cutscene_cap": 25, "fullscreen": True,
              "present_scale": "fit", "ambient_floor": 0.3, "mip_bias": -0.5, "water_reflection": "1024x512",
              "sampler_min_aniso": 16, "shadow_bilinear": True},
     "variants": {"fps_cap": [40, 30, 60, 20, 0], "cutscene_cap": [25, 0, 20, 24, 30], "fullscreen": [True, False],
                  "present_scale": ["fit", "stretch"]}},
    {"id": "custom", "name": "Свои настройки", "description": "Всё, что вы изменили сами: значения запоминаются.",
     "sets": {}},
]
PROFILES_BY_ID = {profile["id"]: profile for profile in PROFILES}
# The tier each profile stands for (the Hardware page's words: Очень низкое .. Ультра, RTX-оптимизированный).
PROFILE_TIERS = {"performance": "Очень низкое", "lite": "Низкое", "balanced": "Среднее", "quality": "Высокое",
                 "ultra": "Ультра", "rtx3060": "RTX 3060 12 GB", "rtx3060-next": "RTX-оптимизированный",
                 "custom": "Свои настройки"}
# What every profile has (the brief: Series S, DLSS quality, cap 30, sharpening 0.4, anisotropy 16, -Stable, the
# short log, precompile, no ray tracing, no frame generation): the schema's defaults are those.
PROFILE_BASE = {key: OPTIONS_BY_ID[key]["default"] for key in PROFILE_KEYS}

_lock = threading.RLock()
_facts_by_ctx: "weakref.WeakKeyDictionary" = weakref.WeakKeyDictionary()
_built: dict = {}              # id(ctx) -> {"at": seconds, "profile_id", "profile_name", "options"}
_switch_cache: dict = {}       # path -> (mtime, {name: description})
_threads: dict = {}            # id(ctx) -> (thread, stop event)


# ---------------------------------------------------------------- small helpers

def _same(a, b) -> bool:
    """Equal as values of a setting: true is not 1, 1 is 1.0."""
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a is b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return math.isfinite(a) and math.isfinite(b) and abs(a - b) < 1e-9
    return a == b


def _value_label(option: dict, value) -> str:
    for item in option.get("values") or []:
        if _same(item["value"], value):
            return item["label"]
    if option["kind"] == "toggle":
        return "вкл." if value else "выкл."
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return _num_text(value, comma=True)
    return str(value)


def _canon(option: dict, value):
    """The value as the schema has it, or ApiError (Russian) when it is not one of the option's."""
    label = option["label"]
    kind = option["kind"]
    if kind == "toggle":
        if not isinstance(value, bool):
            raise ApiError(f"«{label}»: нужно true или false.")
        return value
    if kind == "choice":
        for item in option["values"]:
            if _same(item["value"], value):
                return item["value"]
        shown = ", ".join(item["label"] for item in option["values"])
        raise ApiError(f"«{label}»: такого значения нет. Возможные: {shown}.")
    if kind == "slider":
        if isinstance(value, str):
            try:
                value = float(value.strip().replace(",", "."))
            except ValueError:
                raise ApiError(f"«{label}»: нужно число.") from None
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ApiError(f"«{label}»: нужно число.")
        lo, hi, step = option["min"], option["max"], option["step"]
        if value < lo - 1e-9 or value > hi + 1e-9:
            raise ApiError(f"«{label}»: значение от {_num_text(lo, True)} до {_num_text(hi, True)}.")
        snapped = lo + round((value - lo) / step) * step
        return round(min(hi, max(lo, snapped)), 4)
    if kind == "info":
        raise ApiError(f"«{label}» только показывает значение: его не задают.")
    raise ApiError(f"«{label}» недоступно: {option.get('reason') or 'этого нет в рантайме'}.")


def _clean(option: dict, value):
    """The stored value as the schema has it; None when it is not one (a file of an older version)."""
    try:
        return _canon(option, value)
    except ApiError:
        return None


def _is_off(option: dict, value) -> bool:
    """Whether `value` turns off a feature that is off by default (frame generation, the play build...): that is
    allowed even where the feature is not available, so that one left on can always be turned off."""
    return option["kind"] == "toggle" and value is False and option["default"] is False


# ---------------------------------------------------------------- this PC and this checkout

def remember_facts(ctx, facts: dict | None) -> None:
    """Keeps this PC's facts (the shape of core.read_facts) for this context: the thread of start(ctx) does it, and
    a test hands in made-up ones."""
    _facts_by_ctx[ctx] = facts if isinstance(facts, dict) else None


def _facts(ctx) -> dict | None:
    return _facts_by_ctx.get(ctx)


def _file(repo: str, *parts: str) -> str:
    return os.path.join(repo, *parts)


def _built_with(repo: str, build: str) -> str | None:
    """'dlss' when d3d12/target/<build>/built-with.txt names DLSS, 'no-dlss' when it does not, None when there is no
    such file (a build nobody noted the making of is taken at its word, as play-nvidia.ps1 does)."""
    path = _file(repo, "d3d12", "target", build, "built-with.txt")
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            text = f.read(4096)
    except OSError:
        return None
    return "dlss" if "dlss" in text.lower() else "no-dlss"


def _switches(repo: str) -> dict:
    """The LEONIDA_* names d3d12/docs/switches.md lists, with the text of their row's last column."""
    path = _file(repo, "d3d12", "docs", "switches.md")
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        return {}
    cached = _switch_cache.get(path)
    if cached and cached[0] == mtime:
        return cached[1]
    found: dict = {}
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            for line in f:
                match = re.match(r"\|\s*`(LEONIDA_[A-Z0-9_]+)`\s*\|", line)
                if match:
                    cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
                    text = cells[-1] if len(cells) > 1 else ""
                    text = (text.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
                            .replace("`", ""))
                    found[match.group(1)] = text[:600]
    except OSError:
        return {}
    _switch_cache[path] = (mtime, found)
    return found


_preset_cache: dict = {}      # path -> (mtime, answer)


def script_presets(repo: str) -> dict:
    """What scripts/play-d3d12.ps1 says of its presets, read from the file itself (so a preset changed by its owner
    is shown as it is now): {"names": [the -Preset ValidateSet], "<name>": {"more": {LEONIDA_X: value},
    "title": "key=value;..."}} for the presets whose block has a `$next` table. {} when the file cannot be read."""
    path = _file(repo, "scripts", "play-d3d12.ps1")
    try:
        mtime = os.path.getmtime(path)
    except OSError:
        return {}
    cached = _preset_cache.get(path)
    if cached and cached[0] == mtime:
        return cached[1]
    try:
        with open(path, encoding="utf-8-sig", errors="replace") as f:
            text = f.read()
    except OSError:
        return {}
    answer: dict = {"names": []}
    match = re.search(r"\[ValidateSet\(([^)]*)\)\]\[string\]\$Preset", text)
    if match:
        answer["names"] = [name for name in re.findall(r"'([^']*)'", match.group(1)) if name]
    for name in answer["names"]:
        start = re.search(r"\$Preset -eq '" + re.escape(name) + r"'\)\s*\{", text)
        if not start:
            continue
        rest = text[start.end():]
        end = re.search(r"^\}", rest, re.M)
        block = rest[:end.start()] if end else rest
        table = re.search(r"\$next\s*=\s*\[ordered\]@\{(.*?)^\s*\}", block, re.S | re.M)
        more = dict(re.findall(r"(LEONIDA_[A-Z0-9_]+)\s*=\s*'([^']*)'", table.group(1))) if table else {}
        title = re.search(r"\$nextTitle\s*=\s*'([^']*)'", block)
        answer[name] = {"more": more, "title": title.group(1) if title else ""}
    _preset_cache[path] = (mtime, answer)
    return answer


def _menu_saved(repo: str) -> dict:
    """What the in-game F1 menu saved (d3d12/leonida-settings.txt): it goes over the launcher's switches."""
    path = _file(repo, "d3d12", "leonida-settings.txt")
    saved: dict = {}
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            for line in f:
                match = re.match(r"^\s*(LEONIDA_[A-Z0-9_]+)\s*=(.*)$", line)
                if match:
                    saved[match.group(1)] = match.group(2).strip()
    except OSError:
        return {}
    return saved


def _main_card(facts: dict | None) -> dict:
    """The card a start uses (NVIDIA's first, else the first); {} when not known."""
    if not isinstance(facts, dict):
        return {}
    cards = [c for c in facts.get("gpus", []) if isinstance(c, dict) and isinstance(c.get("name"), str)]
    nvidia = [c for c in cards if "nvidia" in c["name"].lower() or "geforce" in c["name"].lower()]
    return (nvidia or cards or [{}])[0]


def card_name(facts: dict | None, core=None) -> str | None:
    """The card a start uses (NVIDIA's first, else the first), by name; None when not known."""
    name = str(_main_card(facts).get("name", "")).strip()
    return name or None


def card_vram_gb(facts: dict | None) -> float | None:
    """The video memory of the card a start uses, in GB; None when not known."""
    value = _main_card(facts).get("vram_gb")
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0 else None


def environment(ctx, facts: object = ..., ram_gb: object = ...) -> dict:
    """What this PC and checkout have, for availability: {card, ram_gb, dlss_dll, built: {diag, play}, exe: {diag,
    play}, streamline, amd, switches, menu}. `facts` and `ram_gb` replace what is known (tests)."""
    repo = ctx.repo
    if facts is ...:
        facts = _facts(ctx)
    if ram_gb is ...:
        ram_gb = None
        memory = common.memory_status()
        if memory and memory.get("ram_total_mb"):
            ram_gb = memory["ram_total_mb"] / 1024
        elif isinstance(facts, dict) and isinstance(facts.get("ram_gb"), (int, float)):
            ram_gb = float(facts["ram_gb"])
    amd_bin = _file(repo, "d3d12", "amd-sdk", "FidelityFX", "bin")
    return {
        "card": card_name(facts),
        "card_vram_gb": card_vram_gb(facts),
        "facts_known": isinstance(facts, dict),
        "ram_gb": ram_gb,
        "dlss_dll": os.path.isfile(_file(repo, "d3d12", "nvidia-sdk", "DLSS", "lib", "Windows_x86_64", "rel",
                                         "nvngx_dlss.dll")),
        "built": {"diag": _built_with(repo, "diag"), "play": _built_with(repo, "play")},
        "exe": {"diag": os.path.isfile(_file(repo, "d3d12", "target", "diag", "leonida.exe")),
                "play": os.path.isfile(_file(repo, "d3d12", "target", "play", "leonida.exe"))},
        "streamline": os.path.isfile(_file(repo, "d3d12", "nvidia-sdk", "Streamline", "bin", "x64",
                                           "sl.interposer.dll")),
        "amd": all(os.path.isfile(os.path.join(amd_bin, name)) for name in
                   ("amd_fidelityfx_loader_dx12.dll", "amd_fidelityfx_framegeneration_dx12.dll")),
        "switches": _switches(repo),
        "menu": _menu_saved(repo),
        "presets": script_presets(repo),
    }


def _is_rtx(card: str | None) -> bool:
    return bool(card) and re.search(r"\bRTX\b", card, re.I) is not None


def _is_rtx_40_50(card: str | None) -> bool:
    return bool(card) and re.search(r"RTX\s*(40|50)\d\d", card, re.I) is not None


def recommended_profile(env: dict) -> str | None:
    """The profile for this PC's card by the launcher's one rule (hardware.recommend_for, CONTRACT.md): the profile
    made for a card of that name (the RTX 3060 one) when the card has the video memory it was made for, else
    "performance" (the 8 GB RTX 3060 and every other card start from it). None while this PC's facts are not known."""
    if not env.get("facts_known"):
        return None
    card = (env.get("card") or "").casefold()
    vram = env.get("card_vram_gb")
    for profile in PROFILES:
        if profile.get("card") and profile["card"].casefold() in card:
            if vram is not None and vram < profile.get("card_vram_gb", 0):
                return "performance"
            if profile["id"] == "rtx3060" and env.get("exe", {}).get("play"):
                return "rtx3060-next"     # the reference of that card: what Play-VIctory.cmd starts
            return profile["id"]
    return "performance"


def recommendation(ctx, env: dict) -> dict | None:
    """{profile, reason}: the one recommendation of this launcher, as the Play and Monitor pages show it
    (hardware.recommend_for on this PC's facts, with its reason); the same rule here when the hardware module did not
    load. None while the facts are not known."""
    facts = _facts(ctx)
    if not isinstance(facts, dict):
        return None
    hardware = ctx.module("hardware") if hasattr(ctx, "module") else None
    judge = getattr(hardware, "recommend_for", None) if hardware is not None else None
    if callable(judge):
        try:
            caps_of = getattr(hardware, "capabilities", None)
            caps = caps_of(ctx) if callable(caps_of) else None
            try:
                profile, reason = judge(facts, caps, bool(env.get("exe", {}).get("play")))
            except TypeError:   # a hardware module of before 2026-12-06: facts only
                profile, reason = judge(facts)
            if profile in PROFILES_BY_ID and profile != "custom":
                return {"profile": profile, "reason": str(reason or "")}
        except Exception:   # another module's mistake: the same rule is applied here
            traceback.print_exc()
    profile = recommended_profile(env)
    if profile is None:
        return None
    made = PROFILES_BY_ID[profile].get("card")
    reason = (f"Профиль сделан для этой карты ({env.get('card')})." if made else
              "Для этой видеокарты замеров нет: начните с профиля «Производительность».")
    return {"profile": profile, "reason": reason}


def dlss_frame_generation_card(ctx) -> bool | None:
    """Whether this PC's card can make DLSS frame generation (an RTX 40 or 50), the one thing NVIDIA's Streamline
    files serve here; None while the card is not known. The Tools page fetches Streamline only when it can."""
    card = card_name(_facts(ctx))
    return _is_rtx_40_50(card) if card else None


def _build(options: dict, env: dict) -> str:
    return "play" if options.get("build_play") and env["exe"]["play"] else "diag"


def _dlss_reason(options: dict, env: dict) -> str | None:
    """Why DLSS cannot make the picture here; None when it can."""
    card = env.get("card")
    if card and not _is_rtx(card):
        return f"нужна видеокарта NVIDIA RTX, а на этом ПК {card}"
    if not env["dlss_dll"]:
        return ("нет файлов DLSS от NVIDIA: их скачивает d3d12\\Get-NVIDIA-DLSS.cmd (около 60–70 МБ, страница "
                "«Инструменты»)")
    build = _build(options, env)
    if env["built"].get(build) == "no-dlss":
        return f"сборка d3d12\\target\\{build} сделана без DLSS: пересоберите её (страница «Инструменты»)"
    return None


# ---------------------------------------------------------------- what the options mean

def _availability(options: dict, env: dict) -> dict:
    """{id: {"available", "reason", "note", "hidden", "values": [reason or None per value]}} for every option."""
    console = options["console"]
    series_s = console == "series-s"
    dlss_reason = _dlss_reason(options, env)
    upscaler = _effective_upscaler(options, env)
    rt = bool(options["ray_tracing"])
    result: dict = {}
    for option in OPTIONS:
        entry = {"available": True, "reason": None, "note": None, "hidden": False}
        if option.get("values"):
            entry["values"] = [None] * len(option["values"])
        if option["kind"] == "unavailable":
            entry.update(available=False, reason=option.get("reason"))
        result[option["id"]] = entry

    # Console: Series X on a PC under 48 GB of RAM is offered, with the measured warning.
    ram = env.get("ram_gb")
    if ram is not None and ram < BIG_RAM_GB:
        note = (f"На этом ПК {ram:.0f} ГБ ОЗУ: Series X берёт около {NEED_COMMIT_GB['series-x']} ГБ выделяемой "
                "памяти, на ПК с 32 ГБ три запуска закончились её нехваткой.")
        result["console"]["note"] = {"text": note, "tone": "warn"} if not series_s else None
        result["console"]["series_x_warning"] = note

    # Upscaler.
    values = result["upscaler"]["values"]
    if series_s:
        values[0] = f"DLSS недоступен: {dlss_reason}" if dlss_reason else None
        values[2] = ("на Series S это FidelityFX игры: её переведённые шейдеры занимают около 150 мс на кадр на "
                     "ПК-видеокарте")
    else:
        values[0] = f"DLSS недоступен: {dlss_reason}" if dlss_reason else None
        values[1] = "на Series X без DLSS картинку масштабирует сама игра («Апскейлер игры»)"
    if upscaler == "stretch" and options["upscaler"] == "stretch":
        result["upscaler"]["note"] = {"text": "Только для диагностики: края ступенчатые, волосы и сетки точками.",
                                      "tone": "warn"}
    elif options["upscaler"] == "dlss" and dlss_reason:
        fallback = "картинка будет растянута без сглаживания" if series_s else "работает апскейлер игры"
        result["upscaler"]["note"] = {"text": f"DLSS недоступен ({dlss_reason}): {fallback}.", "tone": "bad"}
    elif not series_s and upscaler == "dlss":
        result["upscaler"]["note"] = {"text": "Series X с DLSS — экспериментальный путь: мир на нём пока не "
                                              "освещается.", "tone": "warn"}

    # DLSS mode.
    if series_s:
        for index in (1, 2):
            result["dlss_mode"]["values"][index] = ("Series S рендерит только 1280×720: другие режимы дают чёрный мир "
                                                    "(проверено 01.12.2026), скрипт запуска их не принимает")
    if upscaler != "dlss":
        result["dlss_mode"].update(available=False, reason="режим выбирают только с DLSS")

    # Dynamic resolution.
    if series_s:
        result["dynamic_resolution"].update(available=False,
                                            reason="профиль Series S рендерит фиксированные 1280×720")
    elif upscaler == "dlss":
        result["dynamic_resolution"].update(available=False, reason="с DLSS размер рендера задаёт режим DLSS")

    # The lighting stand-in is off while the rays light the picture.
    for key in LIGHTING:
        if rt:
            result[key].update(available=False,
                               reason="с трассировкой лучей свет считают лучи: заменитель выключен")

    # Title keys and the anisotropy: what "Как в наборе" leaves them at with the set chosen.
    title_set = TITLE_SETS.get(options["title_graphics"])
    file_word = "значение первого файла" if options["title_graphics"] == "original" else "значение файла игры"
    for key in TITLE_KEY_OPTIONS:
        name = OPTIONS_BY_ID[key]["title_key"]
        own = title_set.get(name) if title_set else None
        result[key]["set_value"] = own
        result[key]["set_label"] = _value_label(OPTIONS_BY_ID[key], own) if own is not None else file_word
    result["anisotropy"]["set_value"] = SET_ANISOTROPY if title_set else None
    result["anisotropy"]["set_label"] = f"{SET_ANISOTROPY}×" if title_set else file_word
    water = (title_set or {}).get("waterReflectionRes")
    result["water_reflection"]["set_value"] = water
    result["water_reflection"]["set_label"] = (_value_label(OPTIONS_BY_ID["water_reflection"], water) if water else
                                               file_word)
    # Frame generation: never on by default; never counted as the game's FPS.
    card = env.get("card")
    if not card:
        fg = "нужна RTX 40/50; видеокарта этого ПК ещё не определена"
    elif not _is_rtx_40_50(card):
        fg = f"нужна RTX 40/50 (на этом ПК {card})"
    elif not env["streamline"]:
        fg = "нет файлов Streamline от NVIDIA: их скачивает d3d12\\Get-NVIDIA-DLSS.cmd"
    elif dlss_reason:
        fg = f"нужен DLSS: {dlss_reason}"
    elif rt:
        fg = "с трассировкой лучей генерация кадров DLSS пока не работает"
    else:
        fg = None
    if fg:
        result["dlss_fg"].update(available=False, reason=fg)
    if not env["amd"]:
        result["fsr_fg"].update(available=False, reason="нет файлов AMD: двух подписанных DLL в "
                                                        "d3d12\\amd-sdk\\FidelityFX\\bin (лаунчер их не скачивает)")
    elif dlss_reason:
        result["fsr_fg"].update(available=False, reason=f"ей нужны векторы движения DLSS: {dlss_reason}")

    # Diagnostics.
    if not env["exe"]["play"]:
        result["build_play"].update(available=False,
                                    reason="нет сборки play (d3d12\\target\\play\\leonida.exe): её собирают на "
                                           "странице «Инструменты»")
    if options.get("skip_memory_check"):
        result["skip_memory_check"]["note"] = {"text": "Без проверки нехватка выделяемой памяти проявится уже в "
                                                       "игре.", "tone": "warn"}

    # Experimental switches: shown once the runtime has them.
    for key, name in EXPERIMENTAL:
        if name in env["switches"]:
            result[key]["details"] = env["switches"][name]
        else:
            result[key].update(available=False, hidden=True, reason="этого переключателя пока нет в рантайме")
    return result


def _effective_upscaler(options: dict, env: dict) -> str:
    """dlss | stretch | title: what makes the picture, after what this PC has."""
    series_s = options["console"] == "series-s"
    chosen = options["upscaler"]
    if series_s and chosen == "title":
        chosen = "dlss"
    if not series_s and chosen == "stretch":
        chosen = "title"
    if chosen == "dlss" and _dlss_reason(options, env):
        chosen = "stretch" if series_s else "title"
    return chosen


def _title_set_pairs(options: dict) -> list[tuple[str, str]]:
    """The -TitleSet pairs: single keys whose value differs from what the chosen set writes (all explicit ones when the
    set is 'original' or 'keep'), and motionBlur=true with the motion blur."""
    title_set = TITLE_SETS.get(options["title_graphics"]) or {}
    pairs = []
    for key in TITLE_KEY_OPTIONS:
        value = options[key]
        if value == "set":
            continue
        name = OPTIONS_BY_ID[key]["title_key"]
        own = title_set.get(name)
        if own is not None and _same(own, value):
            continue
        pairs.append((name, _num_text(value)))
    water = options.get("water_reflection", "set")
    if water != "set" and title_set.get("waterReflectionRes") != water:
        width, _x, height = str(water).partition("x")
        pairs += [("waterReflectionResX", width), ("waterReflectionResY", height)]
    if options["motion_blur"] and title_set.get("motionBlur") is not True:
        pairs.append(("motionBlur", "true"))
    return pairs


def anisotropy_arg(options: dict) -> str | None:
    """The value of -Anisotropy a start passes, or None when it passes none: "Как в наборе", or a value the chosen set
    writes itself (every named set writes 16). With 'original' or 'keep' only a value picked here is passed."""
    value = options["anisotropy"]
    if value == "set":
        return None
    if options["title_graphics"] in TITLE_SETS and _same(value, SET_ANISOTROPY):
        return None
    return str(value)


def anisotropy_written(options: dict) -> int | None:
    """What a start writes into the title's file as anisotropicFiltering: the value passed, else the named set's own;
    None when the file keeps its value ('keep', or 'original': the first file's)."""
    value = anisotropy_arg(options)
    if value is not None:
        return int(value)
    return SET_ANISOTROPY if options["title_graphics"] in TITLE_SETS else None


def _anisotropy_text(options: dict) -> str:
    """The anisotropy a start gives, in words: "анизотропия 16× (набор)", "анизотропия как в файле игры"."""
    written = anisotropy_written(options)
    if written is None:
        return ("анизотропия как в первом файле" if options["title_graphics"] == "original" else
                "анизотропия как в файле игры")
    shown = f"{written}×" if written else "0"
    return f"анизотропия {shown}" + (" (набор)" if anisotropy_arg(options) is None else "")


def _more_pairs(options: dict, env: dict) -> list[tuple[str, str]]:
    """This page's -MoreText pairs: only values that differ from the runtime's defaults."""
    pairs = []
    if not options["ray_tracing"]:
        for key in LIGHTING:
            option = OPTIONS_BY_ID[key]
            if not _same(options[key], option["runtime_default"]):
                pairs.append((option["env"], _num_text(options[key])))
    if options["tearing"]:
        pairs.append(("LEONIDA_TEARING", "1"))
    for key in ENV_OPTIONS:
        option = OPTIONS_BY_ID[key]
        if not _same(options[key], option["runtime_default"]):
            pairs.append((option["env"], "1" if options[key] is True else _num_text(options[key])))
    for key, name in EXPERIMENTAL:
        if options.get(key) and name in env["switches"]:
            pairs.append((name, "1"))
    return pairs


def _other_more(ctx) -> list[tuple[str, str]]:
    """LEONIDA_* values other modules add to the one -MoreText (controls: mouse, prompts, key remapping)."""
    pairs: list = []
    for name, module in list(getattr(ctx, "modules", {}).items()):
        if name == "config" or module is None:
            continue
        for hook in MORE_TEXT_HOOKS:
            fn = getattr(module, hook, None)
            if not callable(fn):
                continue
            try:
                got = fn(ctx)
            except ApiError:
                raise
            except Exception:   # another module's mistake must not stop a start: said in the console
                traceback.print_exc()
                break
            if isinstance(got, str):
                got = [part for part in got.split(";") if part.strip()]
            if isinstance(got, dict):
                got = [f"{k}={v}" for k, v in got.items()]
            for item in got or []:
                key, equals, value = str(item).strip().partition("=")
                value = str(value).strip()
                if equals and MORE_NAME.fullmatch(key.strip()) and ";" not in value and "\n" not in value:
                    pairs.append((key.strip(), value))
            break
    return pairs


def _effective(options: dict, env: dict) -> dict:
    """What a start of these options does: the picture, the frame generation, the build, and the warnings."""
    series_s = options["console"] == "series-s"
    upscaler = _effective_upscaler(options, env)
    warnings: list = []
    dlss_reason = _dlss_reason(options, env)
    if options["upscaler"] == "dlss" and dlss_reason:
        warnings.append(f"DLSS недоступен ({dlss_reason}): " +
                        ("картинка будет растянута без сглаживания." if series_s else "работает апскейлер игры."))
    mode = None
    dynamic = False
    render_min = None
    if series_s:
        output = list(SERIES_S_OUTPUT)
        render = list(SERIES_S_RENDER)
        scale = DLSS_SCALE["quality"]
        if upscaler == "dlss":
            mode = "quality"
            key = "dlss-quality"
        else:
            key = "stretch"
    elif upscaler == "dlss":
        mode = options["dlss_mode"]
        output = list(SERIES_X_DLSS_OUTPUT)
        scale = DLSS_SCALE[mode]
        render = [round(output[0] * scale), round(output[1] * scale)]
        key = f"dlss-{mode}"
        warnings.append("Series X с DLSS — экспериментальный путь: мир на нём пока не освещается (о том же "
                        "предупреждает скрипт запуска).")
    else:
        output = list(SERIES_X_OUTPUT)
        render = list(SERIES_X_OUTPUT)
        scale = 1.0
        key = "title"
        dynamic = bool(options["dynamic_resolution"])
        if dynamic:
            render_min = [round(output[0] * SERIES_X_LOWEST / output[1]), SERIES_X_LOWEST]
    if not series_s and env.get("ram_gb") is not None and env["ram_gb"] < BIG_RAM_GB:
        warnings.append(f"На этом ПК {env['ram_gb']:.0f} ГБ ОЗУ: Series X берёт около {NEED_COMMIT_GB['series-x']} "
                        "ГБ выделяемой памяти (ОЗУ плюс файл подкачки), на ПК с 32 ГБ три запуска закончились её "
                        "нехваткой. Для 32 ГБ — Series S.")
    if series_s and options["upscaler"] == "stretch":
        warnings.append("Без DLSS картинка растягивается без сглаживания: ступенчатые края, точечные волосы. Это "
                        "режим для диагностики.")
    availability = _availability(options, env)
    frame_gen = None
    if options["dlss_fg"] and availability["dlss_fg"]["available"]:
        frame_gen = "dlss"
    elif options["fsr_fg"] and availability["fsr_fg"]["available"]:
        frame_gen = "fsr"
    if frame_gen:
        warnings.append("Генерация кадров включена: показанных кадров больше, но FPS игры считается по нарисованным.")
    if options["ray_tracing"]:
        warnings.append("Трассировка лучей: на RTX 4060 Ti с ней было от 3 до 7 кадров/с, до 4 ГБ видеопамяти "
                        "дополнительно и несколько минут сборки шейдеров при первом запуске.")
    if options["skip_memory_check"]:
        warnings.append("Проверка памяти пропускается: при нехватке выделяемой памяти игра может закончиться "
                        "ошибкой в компиляторе шейдеров.")
    menu = env.get("menu") or {}
    if menu:
        shown = ", ".join(sorted(menu)[:6]) + (" и другие" if len(menu) > 6 else "")
        warnings.append(f"Меню F1 сохранило свои значения (d3d12\\leonida-settings.txt): {shown}. Они действуют "
                        "поверх лаунчера.")
    cushion = 0
    if env.get("ram_gb") is not None and env["ram_gb"] < BIG_RAM_GB:
        cushion = CUSHION_MB[options["console"]]
    return {"upscaler": upscaler, "upscaler_key": key, "dlss_mode": mode, "output": output, "render": render,
            "render_min": render_min, "render_scale": scale, "dynamic": dynamic, "frame_gen": frame_gen,
            "build": _build(options, env), "lighting": not options["ray_tracing"], "cushion_mb": cushion,
            "warnings": warnings, "availability": availability}


def _antialiasing_text(upscaler: str) -> str:
    return {"dlss": "DLSS", "stretch": "Нет: края ступенчатые",
            "title": "Собственный апскейлер игры"}[upscaler]


def _summary(options: dict, env: dict | None = None) -> list[str]:
    """Short Russian lines of what a set of options gives (for profile cards and the summary bar)."""
    series_s = options["console"] == "series-s"
    upscaler = _effective_upscaler(options, env) if env else (
        "dlss" if options["upscaler"] == "dlss" else ("stretch" if series_s else "title"))
    lines = ["Series S" if series_s else "Series X"]
    if series_s:
        lines.append("DLSS «Качество» 1280×720 → 1920×1080" if upscaler == "dlss" else
                     "растяжение 1280×720 → 1920×1080")
    elif upscaler == "dlss":
        mode = options["dlss_mode"]
        scale = DLSS_SCALE[mode]
        out = SERIES_X_DLSS_OUTPUT
        lines.append(f"DLSS «{_value_label(OPTIONS_BY_ID['dlss_mode'], mode)}» "
                     f"{round(out[0] * scale)}×{round(out[1] * scale)} → {out[0]}×{out[1]}")
    else:
        lines.append("апскейлер игры, 1080–1440 строк" if options["dynamic_resolution"] else
                     "апскейлер игры, 2560×1440")
    lines.append(f"набор игры «{TITLE_SET_NAMES.get(options['title_graphics'], options['title_graphics'])}»")
    cap = options["fps_cap"]
    lines.append(f"до {cap} кадров/с" if cap else "без ограничения кадров")
    lines.append(f"резкость {_num_text(options['sharpen'], True)}")
    lines.append(_anisotropy_text(options))
    lines.append("во весь экран" if options["fullscreen"] else "в окне")
    if options["ray_tracing"]:
        lines.append("трассировка лучей")
    return lines


# ---------------------------------------------------------------- the stored choice

def profile_options(profile_id: str, overrides: dict | None = None) -> dict:
    """The profile options of a named profile (not "custom"), with its own variants laid over them."""
    profile = PROFILES_BY_ID[profile_id]
    options = dict(PROFILE_BASE)
    options.update(profile.get("sets", {}))
    for key, value in (overrides or {}).items():
        for allowed in profile.get("variants", {}).get(key) or []:
            if _same(value, allowed):
                options[key] = allowed
    return options


def _default_profile(ctx, env: dict) -> str:
    """The profile of a first start and of a reset: the one recommendation (hardware.recommend_for), else
    "Производительность" while this PC's card is not known."""
    found = recommendation(ctx, env)
    return found["profile"] if found else "performance"


def _load(ctx, env: dict) -> dict:
    """{profile, options (every settable one), custom (profile options or None), overrides, saved}."""
    raw = ctx.read_json(STORE, {})
    profile = raw.get("profile") if isinstance(raw.get("profile"), str) else None
    if profile not in PROFILES_BY_ID:
        profile = None
    overrides: dict = {}
    stored_overrides = raw.get("per_profile_overrides")
    if isinstance(stored_overrides, dict):
        for pid, values in stored_overrides.items():
            if pid in PROFILES_BY_ID and pid != "custom" and isinstance(values, dict):
                own, kept = profile_options(pid), profile_options(pid, values)
                diff = {key: kept[key] for key in values if key in kept and not _same(kept[key], own[key])}
                if diff:
                    overrides[pid] = diff
    options = {key: OPTIONS_BY_ID[key]["default"] for key in SETTABLE}
    saved = profile is not None
    if profile is None:
        profile = _default_profile(ctx, env)
        options.update(profile_options(profile, overrides.get(profile)))
    else:
        stored = raw.get("options") if isinstance(raw.get("options"), dict) else {}
        if profile != "custom":
            options.update(profile_options(profile, overrides.get(profile)))
        for key in SETTABLE:
            if key in stored:
                value = _clean(OPTIONS_BY_ID[key], stored[key])
                if value is not None and (profile == "custom" or not OPTIONS_BY_ID[key]["profile"]):
                    options[key] = value
    if profile_preset(profile) and env["exe"]["play"]:
        options["build_play"] = True     # what that profile starts, as Play-VIctory.cmd: shown so in Diagnostics
    custom = None
    if isinstance(raw.get("custom"), dict):
        custom = dict(PROFILE_BASE)
        for key in PROFILE_KEYS:
            if key in raw["custom"]:
                value = _clean(OPTIONS_BY_ID[key], raw["custom"][key])
                if value is not None:
                    custom[key] = value
    return {"profile": profile, "options": options, "custom": custom, "overrides": overrides, "saved": saved,
            "updated": raw.get("updated") if isinstance(raw.get("updated"), (int, float)) else None}


def _save(ctx, data: dict) -> None:
    ctx.write_json(STORE, {
        "version": VERSION,
        "profile": data["profile"],
        "options": {key: data["options"][key] for key in SETTABLE},
        "custom": data["custom"],
        "per_profile_overrides": {k: v for k, v in data["overrides"].items() if v},
        "updated": time.time(),
    })


def _adjust(options: dict, changed: str) -> list[dict]:
    """Options that follow one just changed (a console without that upscaler, one frame generation at a time). The
    changes are made in `options` and returned for the page to say."""
    done = []

    def put(key, value):
        if not _same(options[key], value):
            options[key] = value
            done.append({"id": key, "label": OPTIONS_BY_ID[key]["label"],
                         "value": value, "value_label": _value_label(OPTIONS_BY_ID[key], value)})

    if changed in ("console", "upscaler") or changed is None:
        if options["console"] == "series-s":
            if options["upscaler"] == "title":
                put("upscaler", "dlss")
            if options["dlss_mode"] != "quality":
                put("dlss_mode", "quality")
        elif options["upscaler"] == "stretch" or (changed == "console" and options["upscaler"] == "dlss"):
            # Series X's working picture is the title's own upscaler: its DLSS path does not light the world yet.
            put("upscaler", "title")
    if changed == "dlss_fg" and options["dlss_fg"]:
        put("fsr_fg", False)
    if changed == "fsr_fg" and options["fsr_fg"]:
        put("dlss_fg", False)
    return done


# ---------------------------------------------------------------- what other parts ask

def _current(ctx) -> tuple[dict, dict]:
    env = environment(ctx)
    with _lock:
        data = _load(ctx, env)
    return data, env


def _describe(data: dict, env: dict) -> dict:
    options = data["options"]
    eff = _effective(options, env)
    profile = PROFILES_BY_ID[data["profile"]]
    preset = profile.get("preset")
    if preset:
        own = (env.get("presets") or {}).get(preset) or {}
        problem = preset_problem(preset, env)
        warnings = list(eff["warnings"]) + ([f"Профиль не запустить: {problem}."] if problem else [])
        return dict(_describe_options(profile, options, eff), preset=preset, preset_more=dict(own.get("more") or {}),
                    preset_title=own.get("title") or "", preset_problem=problem, build="play",
                    title_set={}, more_text=({"LEONIDA_FPS_CAP_CUTSCENE": str(options["cutscene_cap"])}
                                             if options["cutscene_cap"] else {}),
                    summary=[f"пресет {preset}"] + _summary(options, env) + ["сборка play"], warnings=warnings)
    return dict(_describe_options(profile, options, eff), preset=None, preset_more=None, preset_title=None,
                preset_problem=None, title_set=dict(_title_set_pairs(options)),
                more_text=dict(_more_pairs(options, env)), build=eff["build"], summary=_summary(options, env),
                warnings=eff["warnings"])


def _describe_options(profile: dict, options: dict, eff: dict) -> dict:
    return {
        "console": options["console"],
        "profile_id": profile["id"],
        "profile_name": profile["name"],
        "upscaler": eff["upscaler_key"],
        "output": eff["output"],
        "render": eff["render"],
        "render_min": eff["render_min"],
        "render_scale": eff["render_scale"],
        "dynamic_resolution": eff["dynamic"],
        "fps_cap": options["fps_cap"],
        "sharpen": options["sharpen"],
        "title_graphics": options["title_graphics"],
        "anisotropy": anisotropy_written(options),
        "anisotropy_arg": anisotropy_arg(options),
        "anisotropy_text": _anisotropy_text(options),
        "ray_tracing": bool(options["ray_tracing"]),
        "fullscreen": bool(options["fullscreen"]),
        "present_scale": options["present_scale"],
        "motion_blur": bool(options["motion_blur"]),
        "frame_generation": eff["frame_gen"],
        "antialiasing": _antialiasing_text(eff["upscaler"]),
        "cutscene_cap": options["cutscene_cap"],
        "commit_cushion_mb": eff["cushion_mb"],
        "full_log": bool(options["full_log"]),
        "precompile": bool(options["precompile"]),
    }


def describe(ctx) -> dict:
    """What the options chosen mean: {console, profile_id, profile_name, upscaler ("dlss-quality" | "dlss-balanced" |
    "dlss-performance" | "stretch" | "title"), output [w,h], render [w,h], render_scale, dynamic_resolution, fps_cap
    (0 = none), sharpen, title_graphics, anisotropy, ray_tracing, fullscreen, warnings [str], ...}. "anisotropy" is
    what the start writes into the title's file (the value passed or the named set's 16; None when the file keeps its
    own), "anisotropy_arg" the -Anisotropy passed (None: none). Cheap: no process is started."""
    data, env = _current(ctx)
    return _describe(data, env)


def profile_preset(profile_id: str | None) -> str | None:
    """The script's -Preset a profile starts through (the RTX-optimized one), else None."""
    return (PROFILES_BY_ID.get(profile_id or "") or {}).get("preset")


def preset_problem(preset: str, env: dict) -> str | None:
    """Why a start through `preset` cannot be made here (Russian), else None."""
    names = (env.get("presets") or {}).get("names")
    if names is not None and preset not in names:
        return (f"скрипт запуска (scripts\\play-d3d12.ps1) не знает пресета {preset}: в этой копии репозитория его "
                "нет")
    if not env["exe"]["play"]:
        return ("нет сборки play (d3d12\\target\\play\\leonida.exe), а этот профиль запускает её, как "
                "Play-VIctory.cmd: соберите её на странице «Инструменты» («Пересобрать play»)")
    return None


def _preset_argv(ctx, data: dict, env: dict, preset: str, game: str, data_dir: str, prepare_only: bool,
                 extra_more: list | None) -> list[str]:
    """The start through the script's own preset, in the order Play-VIctory.cmd has it: -Game -Data -Preset -FpsCap
    -MoreText -Fullscreen -PresentScale -Build play, then the diagnostics. Only the profile's variants are passed:
    the preset sets the console, DLSS, -Stable, the short log, the title's set, the sharpening and its candidates
    itself (and refuses the switches that clash with it)."""
    options = data["options"]
    problem = preset_problem(preset, env)
    if problem:
        raise ApiError(f"Профиль «{PROFILES_BY_ID[data['profile']]['name']}» не запустить: {problem}.", status=409)
    argv = ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
            os.path.join(ctx.repo, "scripts", "play-d3d12.ps1"), "-Game", game]
    if data_dir:
        argv += ["-Data", data_dir]
    argv += ["-Preset", preset, "-FpsCap", str(options["fps_cap"])]
    more = []
    if options["cutscene_cap"]:
        more.append(("LEONIDA_FPS_CAP_CUTSCENE", str(options["cutscene_cap"])))
    seen = {key for key, _ in more}
    for key, value in (extra_more if extra_more is not None else _other_more(ctx)):
        if key not in seen:
            more.append((key, value))
            seen.add(key)
    if more:
        argv += ["-MoreText", ";".join(f"{k}={v}" for k, v in more)]
    if options["fullscreen"]:
        argv.append("-Fullscreen")
    argv += ["-PresentScale", options["present_scale"], "-Build", "play"]
    if options["full_log"]:
        argv.append("-Log")
    if not prepare_only:
        if not options["precompile"]:
            argv.append("-NoPrecompile")
        if options["capture"]:
            argv.append("-Capture")
        if options["measure"]:
            argv.append("-Measure")
    if options["skip_memory_check"]:
        argv.append("-SkipMemoryCheck")
    if prepare_only:
        argv.append("-PrepareOnly")
    return argv


def _argv(ctx, data: dict, env: dict, prepare_only: bool = False, game: str | None = None,
          extra_more: list | None = None) -> list[str]:
    options = data["options"]
    eff = _effective(options, env)
    settings = ctx.settings()
    game = (game if game is not None else settings.get("game_dir", "")).strip()
    if not game:
        raise ApiError("Папка игры не выбрана: укажите папку, где лежит game_scarlett_master.exe.", status=409)
    data_dir = str(settings.get("data_dir", "")).strip()
    preset = profile_preset(data["profile"])
    if preset:
        return _preset_argv(ctx, data, env, preset, game, data_dir, prepare_only, extra_more)
    argv = ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
            os.path.join(ctx.repo, "scripts", "play-d3d12.ps1"), "-Game", game]
    if data_dir:
        argv += ["-Data", data_dir]
    series_s = options["console"] == "series-s"
    argv.append("-SeriesS" if series_s else "-SeriesX")
    if eff["upscaler"] == "dlss":
        argv += ["-Dlss", eff["dlss_mode"]]
    else:
        argv.append("-NoDlss")
        if not series_s:   # the title's own upscaler: its dynamic resolution, or one height held
            argv += ["-Lowest", str(SERIES_X_LOWEST)] if eff["dynamic"] else ["-Resolution", str(SERIES_X_OUTPUT[1])]
    argv.append("-Stable")
    argv.append("-Log" if options["full_log"] else "-QuietLog")
    if eff["frame_gen"] == "dlss":
        argv += ["-FrameGen", "2"]
    else:
        argv.append("-NoFrameGen")
    if eff["frame_gen"] == "fsr":
        argv.append("-FsrFrameGen")
    argv += ["-FpsCap", str(options["fps_cap"])]
    argv += ["-Sharpen", _num_text(options["sharpen"])]
    argv += ["-TitleGraphics", options["title_graphics"]]
    anisotropy = anisotropy_arg(options)
    if anisotropy is not None:   # (the named sets write 16 themselves; 'keep' and 'original' only what is picked)
        argv += ["-Anisotropy", anisotropy]
    title_pairs = _title_set_pairs(options)
    if title_pairs:
        argv += ["-TitleSet", ";".join(f"{k}={v}" for k, v in title_pairs)]
    more = _more_pairs(options, env)
    seen = {key for key, _ in more}
    for key, value in (extra_more if extra_more is not None else _other_more(ctx)):
        if key not in seen:
            more.append((key, value))
            seen.add(key)
    if more:
        argv += ["-MoreText", ";".join(f"{k}={v}" for k, v in more)]
    if options["fullscreen"]:
        argv.append("-Fullscreen")
    argv += ["-PresentScale", options["present_scale"]]
    if options["ray_tracing"]:
        argv.append("-RayTracing")
    if options["motion_blur"]:
        argv.append("-MotionBlur")
    if not prepare_only:
        if not options["precompile"]:
            argv.append("-NoPrecompile")
        if options["capture"]:
            argv.append("-Capture")
        if options["measure"]:
            argv.append("-Measure")
    if options["skip_memory_check"]:
        argv.append("-SkipMemoryCheck")
    if eff["build"] == "play":
        argv += ["-Build", "play"]
    if prepare_only:
        argv.append("-PrepareOnly")
    return argv


def play_command(ctx, prepare_only: bool = False) -> list[str]:
    """The full argv that starts the game (powershell ... scripts/play-d3d12.ps1 -Game ... and the switches of the
    options chosen); with prepare_only the one that prepares the shaders and stops (-PrepareOnly: nothing of a run
    itself, so no -NoPrecompile, -Capture or -Measure). Raises ApiError when the game folder is not set. Called by the
    runner and by the tools."""
    data, env = _current(ctx)
    argv = _argv(ctx, data, env, prepare_only=prepare_only)
    if not prepare_only:
        with _lock:
            _built[id(ctx)] = {"at": time.time(), "profile_id": data["profile"],
                               "profile_name": PROFILES_BY_ID[data["profile"]]["name"],
                               "options": dict(data["options"])}
    return argv


def profile_command(ctx, profile_id: str, game: str | None = None) -> list[str]:
    """The command a start of `profile_id` with its own values and no diagnostics would run, without choosing it
    (the Installation page compares it with the owner's Play-VIctory.cmd). ApiError as play_command."""
    if profile_id not in PROFILES_BY_ID or profile_id == "custom":
        raise ApiError(f"Нет такого профиля: «{profile_id}».", status=404)
    data, env = _current(ctx)
    options = {key: OPTIONS_BY_ID[key]["default"] for key in SETTABLE}
    options.update(profile_options(profile_id))
    return _argv(ctx, dict(data, profile=profile_id, options=options), env, game=game, extra_more=[])


def ps_line(argv: list[str]) -> str:
    """The argv as one line to paste into PowerShell (a word with anything but letters, digits and _-.:\\/ is put in
    single quotes, a quote in it doubled)."""
    return " ".join(arg if re.fullmatch(r"[A-Za-z0-9_\-.:\\/]+", arg) else "'" + arg.replace("'", "''") + "'"
                    for arg in argv)


# ---------------------------------------------------------------- measured runs

def _number(value) -> float | None:
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(
        value) else None


def _scene_numbers(scene: dict) -> dict | None:
    if not isinstance(scene, dict):
        return None
    keys = ("fps_average", "fps_median", "fps_1_percent_low", "fps_01_percent_low", "fps_least", "frame_ms_median",
            "frame_ms_99th", "frame_ms_longest", "frames", "seconds", "frames_of_250_ms_or_more", "frames_over_1_s")
    numbers = {key: _number(scene.get(key)) for key in keys}
    if numbers["fps_average"] is None:
        return None
    return numbers


def _when(value) -> float | None:
    """Unix seconds of a time a history entry may give (seconds, milliseconds or ISO text)."""
    number = _number(value)
    if number is not None:
        return number / 1000 if number > 1e11 else number
    if isinstance(value, str):
        for shape in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
            try:
                return time.mktime(time.strptime(value[:19], shape))
            except ValueError:
                continue
    return None


def _from_runner(ctx) -> list[dict]:
    """Runs of the runner's history that name a profile of this page and carry the scene's numbers of at least
    MEASURED_SCENE_S seconds of the scene (as _record_run keeps them)."""
    runner = ctx.module("runner") if hasattr(ctx, "module") else None
    if runner is None:
        return []
    entries: list = []
    try:
        history = getattr(runner, "history", None)
        if callable(history):
            got = history(ctx)
            if isinstance(got, dict):
                got = got.get("runs") or got.get("history") or []
            entries = list(got or [])
        if not entries and callable(getattr(runner, "last_run", None)):
            last = runner.last_run(ctx)
            entries = [last] if isinstance(last, dict) else []
    except Exception:   # the runner's own mistake: the profile cards fall back to this module's note
        traceback.print_exc()
        return []
    found = []
    for entry in entries[-200:]:
        if not isinstance(entry, dict):
            continue
        pid = None
        for holder in (entry, entry.get("config"), entry.get("describe"), entry.get("picture_asked"),
                       entry.get("profile") if isinstance(entry.get("profile"), dict) else None):
            if isinstance(holder, dict):
                candidate = holder.get("profile_id") or (holder.get("profile") if isinstance(holder.get("profile"),
                                                                                             str) else None)
                if candidate in PROFILES_BY_ID:
                    pid = candidate
                    break
        if pid is None:
            continue
        scene = None
        for holder in (entry, entry.get("status"), entry.get("final_status"), entry.get("summary"),
                       entry.get("last_status")):
            if isinstance(holder, dict) and isinstance(holder.get("scene"), dict):
                scene = _scene_numbers(holder["scene"])
                if scene:
                    break
        if not scene or (scene.get("seconds") or 0) < MEASURED_SCENE_S:
            continue        # (a run that ended a few seconds into the scene is its load, not a measurement)
        at = None
        for key in ("ended", "ended_at", "finished", "started", "started_at", "at", "when"):
            at = _when(entry.get(key))
            if at is not None:
                break
        asked = entry.get("describe") if isinstance(entry.get("describe"), dict) else (
            entry.get("config") if isinstance(entry.get("config"), dict) else {})
        found.append({"profile_id": pid, "at": at, "scene": scene, "source": "runner",
                      "fps_cap": asked.get("fps_cap"), "title_graphics": asked.get("title_graphics")})
    return found


def measured(ctx) -> dict:
    """{profile_id: the newest run of it with MEASURED_SCENE_S seconds of the scene at least: {at, scene:
    {fps_average, fps_median, fps_1_percent_low, seconds, frames, ...}, source, fps_cap, title_graphics}}."""
    best: dict = {}
    own = ctx.read_json(RUNS_STORE, {})
    for pid, entry in (own.get("profiles") or {}).items() if isinstance(own.get("profiles"), dict) else []:
        if pid in PROFILES_BY_ID and isinstance(entry, dict) and isinstance(entry.get("scene"), dict):
            scene = _scene_numbers(entry["scene"])
            if scene and (scene.get("seconds") or 0) >= MEASURED_SCENE_S:
                best[pid] = dict(entry, scene=scene, source="launcher")
    for entry in _from_runner(ctx):
        pid = entry["profile_id"]
        if pid not in best or (entry.get("at") or 0) >= (best[pid].get("at") or 0):
            best[pid] = entry
    return best


def _record_run(ctx, started: dict, status: dict) -> bool:
    """Keeps the scene's numbers of a run that reached the scene (20 s of it at least) for its profile."""
    scene = _scene_numbers(status.get("scene") if isinstance(status, dict) else None)
    if not scene or (scene.get("seconds") or 0) < MEASURED_SCENE_S:
        return False
    options = started.get("options") or {}
    entry = {"at": time.time(), "started": started.get("at"), "profile_id": started["profile_id"],
             "profile_name": started.get("profile_name"), "scene": scene,
             "fps_cap": options.get("fps_cap"), "title_graphics": options.get("title_graphics"),
             "console": options.get("console"),
             "picture": status.get("picture") if isinstance(status.get("picture"), dict) else None}

    def change(data):
        if not isinstance(data.get("profiles"), dict):
            data["profiles"] = {}
        data["profiles"][started["profile_id"]] = entry
        return data

    ctx.update_json(RUNS_STORE, {}, change)
    return True


def _watch(ctx, stop: threading.Event) -> None:
    """The module's thread: this PC's facts (from the hardware module, else read once here), and the runs it sees
    end (the bus's last "run" and "status": read, never subscribed to)."""
    began = time.monotonic()
    own_read = False
    next_facts = 0.0
    running = False
    started: dict | None = None
    last_status: dict | None = None
    while not stop.is_set():
        now = time.monotonic()
        if now >= next_facts:
            facts = None
            hardware = ctx.module("hardware")
            try:
                facts = hardware.facts(ctx) if hardware is not None and callable(getattr(hardware, "facts",
                                                                                          None)) else None
            except Exception:
                traceback.print_exc()
            # (Read here only when the hardware module had nothing for 20 s, and never in preview mode.)
            if not isinstance(facts, dict) and not own_read and now - began > 20 and ctx.can_run:
                own_read = True
                try:
                    facts = ctx.core.read_facts()
                except Exception:
                    traceback.print_exc()
            if isinstance(facts, dict) and card_name(facts) != card_name(_facts(ctx)):
                remember_facts(ctx, facts)
                ctx.changed("config")
            elif isinstance(facts, dict):
                remember_facts(ctx, facts)
            next_facts = now + (5 if _facts(ctx) is None else 60)
        try:
            run = ctx.bus.last("run")
            now_running = isinstance(run, dict) and run.get("running") is True
            if now_running and not running:
                with _lock:
                    built = _built.get(id(ctx))
                if built and time.time() - built["at"] < 300:
                    started = dict(built, at=time.time())
                else:
                    data, _env = _current(ctx)
                    started = {"at": time.time(), "profile_id": data["profile"],
                               "profile_name": PROFILES_BY_ID[data["profile"]]["name"], "options": data["options"]}
                last_status = None
            if now_running:
                status = ctx.bus.last("status")
                if isinstance(status, dict) and started:
                    updated = _number(status.get("updated_unix_ms"))
                    if updated is None or updated / 1000 >= started["at"] - 5:
                        last_status = status
            if running and not now_running and started and last_status:
                if _record_run(ctx, started, last_status):
                    ctx.changed("config")
                started, last_status = None, None
            running = now_running
        except Exception:   # never let the note of a run end this thread
            traceback.print_exc()
        stop.wait(2.0)


def start(ctx) -> None:
    stop = threading.Event()
    thread = threading.Thread(target=_watch, args=(ctx, stop), name="victora-config", daemon=True)
    _threads[id(ctx)] = (thread, stop)
    thread.start()


def stop(ctx) -> None:
    entry = _threads.pop(id(ctx), None)
    if entry:
        entry[1].set()
        entry[0].join(timeout=3)


# ---------------------------------------------------------------- answers

def schema(ctx=None) -> dict:
    """The options, groups and profiles as data (the page builds itself from it)."""
    options = []
    for option in OPTIONS:
        shown = {k: v for k, v in option.items() if v is not None or k in ("default",)}
        options.append(shown)
    profiles = []
    for profile in PROFILES:
        entry = {"id": profile["id"], "name": profile["name"], "description": profile["description"],
                 "card": profile.get("card"), "variants": profile.get("variants", {}),
                 "reference": profile.get("reference"), "preset": profile.get("preset"),
                 "build": profile.get("build"), "tier": PROFILE_TIERS.get(profile["id"])}
        if profile["id"] != "custom":
            options_of = profile_options(profile["id"])
            entry["summary"] = ([f"пресет {profile['preset']}"] if profile.get("preset") else []) + _summary(options_of)
            entry["sets"] = {k: options_of[k] for k in ("console", "upscaler", "dlss_mode", "title_graphics", "fps_cap",
                                                         "sharpen", "anisotropy", "fullscreen", "present_scale",
                                                         "cutscene_cap")}
        profiles.append(entry)
    return {"groups": GROUPS, "options": options, "profiles": profiles,
            "title_sets": {k: dict(v) for k, v in TITLE_SETS.items()}}


def full_state(ctx, data: dict | None = None, env: dict | None = None, adjusted: list | None = None) -> dict:
    """Everything the page shows: the values, what is available and why, what they mean, the command, the runs."""
    if data is None or env is None:
        data, env = _current(ctx)
    options = data["options"]
    eff = _effective(options, env)
    describe_now = _describe(data, env)
    info = {
        "output_resolution": f"{eff['output'][0]}×{eff['output'][1]}",
        "render_resolution": (f"{eff['render_min'][0]}×{eff['render_min'][1]} – {eff['render'][0]}×{eff['render'][1]}"
                              if eff["render_min"] else f"{eff['render'][0]}×{eff['render'][1]}"),
        "render_scale": (f"{_num_text(eff['render_min'][1] / eff['output'][1], True)} – 1"
                         if eff["render_min"] else _num_text(round(eff["render_scale"], 3), True)),
        "antialiasing": _antialiasing_text(eff["upscaler"]),
        "vsync": "Кадр показывается сразу (tearing)" if options["tearing"] else "Кадр ждёт обновления экрана",
    }
    command: dict = {"argv": None, "line": None, "error": None}
    try:
        argv = _argv(ctx, data, env)
        command = {"argv": argv, "line": ps_line(argv), "error": None}
    except ApiError as err:
        command["error"] = err.message
    profile = PROFILES_BY_ID[data["profile"]]
    recommended = recommendation(ctx, env)
    running = False
    runner = ctx.module("runner")
    try:   # the runner's own flag (cheap): ctx.game_running() would ask tasklist on every change
        running = bool(runner is not None and runner.is_running())
    except Exception:
        traceback.print_exc()
    return {
        "profile": profile["id"],
        "profile_name": profile["name"],
        "saved": data["saved"],
        "updated": data["updated"],
        "options": {key: options[key] for key in SETTABLE},
        "custom": data["custom"],
        "overrides": data["overrides"],
        "availability": eff["availability"],
        "info": info,
        "describe": describe_now,
        "command": command,
        "measured": measured(ctx),
        "recommended": (recommended or {}).get("profile"),
        "recommended_reason": (recommended or {}).get("reason"),
        "env": {"card": env["card"], "facts_known": env["facts_known"],
                "ram_gb": round(env["ram_gb"], 1) if env["ram_gb"] is not None else None,
                "dlss_files": env["dlss_dll"], "dlss_reason": _dlss_reason(options, env),
                "build": eff["build"], "play_build": env["exe"]["play"],
                "menu_keys": sorted(env["menu"])},
        "running": running,
        "can_run": bool(ctx.can_run),
        "adjusted": adjusted or [],
    }


def set_option(ctx, option_id: str, value, confirmed: bool = False) -> dict:
    """Sets one option (validated against the schema and what this PC has) and answers the new full state."""
    option = OPTIONS_BY_ID.get(option_id) if isinstance(option_id, str) else None
    if option is None:
        raise ApiError(f"Нет такой настройки: «{option_id}».", status=404)
    env = environment(ctx)
    with _lock:
        data = _load(ctx, env)
        options = data["options"]
        value = _canon(option, value)
        availability = _availability(options, env)[option_id]
        if not availability["available"] and not _is_off(option, value):
            raise ApiError(f"«{option['label']}» недоступно: {availability['reason']}.", status=409)
        if option.get("values") and availability.get("values"):
            index = next(i for i, item in enumerate(option["values"]) if _same(item["value"], value))
            reason = availability["values"][index]
            if reason and not _same(options[option_id], value):
                raise ApiError(f"«{option['label']}» — «{option['values'][index]['label']}»: {reason}.", status=409)
        if option_id == "ray_tracing" and value is True and not confirmed:
            raise ApiError("Трассировку лучей включают только с подтверждением на странице «Графика».", status=409)
        before = options[option_id]
        options[option_id] = value
        adjusted = _adjust(options, option_id)
        if option["profile"] and not (_same(before, value) and not adjusted):
            profile = PROFILES_BY_ID[data["profile"]]
            variants = profile.get("variants", {}).get(option_id)
            if (data["profile"] != "custom" and variants and not adjusted
                    and any(_same(value, v) for v in variants)):
                own = profile_options(data["profile"])[option_id]
                kept = data["overrides"].setdefault(data["profile"], {})
                if _same(own, value):
                    kept.pop(option_id, None)
                else:
                    kept[option_id] = value
            else:
                data["profile"] = "custom"
        if data["profile"] == "custom":
            data["custom"] = {key: options[key] for key in PROFILE_KEYS}
        _save(ctx, data)
        data = _load(ctx, env)
    ctx.changed("config")
    return full_state(ctx, data, env, adjusted)


def choose_profile(ctx, profile_id: str) -> dict:
    """Takes a profile's whole option set (the diagnostics stay as they are) and answers the new full state."""
    if not isinstance(profile_id, str) or profile_id not in PROFILES_BY_ID:
        raise ApiError(f"Нет такого профиля: «{profile_id}».", status=404)
    env = environment(ctx)
    with _lock:
        data = _load(ctx, env)
        if profile_id == "custom":
            data["options"].update(data["custom"] or {key: data["options"][key] for key in PROFILE_KEYS})
            data["custom"] = {key: data["options"][key] for key in PROFILE_KEYS}
        else:
            data["options"].update(profile_options(profile_id, data["overrides"].get(profile_id)))
        data["profile"] = profile_id
        _save(ctx, data)
        data = _load(ctx, env)
    ctx.changed("config")
    return full_state(ctx, data, env)


def reset(ctx) -> dict:
    """Everything back to the defaults: the recommended profile (hardware.recommend_for: the one for this card, else
    "Производительность"), the diagnostics off, the custom values and the profiles' variants forgotten."""
    env = environment(ctx)
    with _lock:
        profile = _default_profile(ctx, env)
        options = {key: OPTIONS_BY_ID[key]["default"] for key in SETTABLE}
        options.update(profile_options(profile))
        _save(ctx, {"profile": profile, "options": options, "custom": None, "overrides": {}})
        data = _load(ctx, env)
    ctx.changed("config")
    return full_state(ctx, data, env)


def restore_title_file(ctx) -> dict:
    """The title's settings file back to its first values at the next start: -TitleGraphics original with nothing
    written over it (the anisotropy and every single key "Как в наборе", the motion blur off, which would write
    motionBlur=true). The profile becomes "Свои настройки" when that changed anything. Answers the new full state."""
    env = environment(ctx)
    changes = {"title_graphics": "original", "anisotropy": "set", "motion_blur": False, "water_reflection": "set"}
    changes.update({key: "set" for key in TITLE_KEY_OPTIONS})
    with _lock:
        data = _load(ctx, env)
        options = data["options"]
        moved = [key for key, value in changes.items() if not _same(options[key], value)]
        options.update(changes)
        if moved:
            data["profile"] = "custom"
            data["custom"] = {key: options[key] for key in PROFILE_KEYS}
        _save(ctx, data)
        data = _load(ctx, env)
    ctx.changed("config")
    return full_state(ctx, data, env)


def _dry_run(ctx) -> dict:
    """The real "-DryRun" of the current command as a job (the script prints its memory check and every setting and
    starts nothing); in preview mode what would be run."""
    data, env = _current(ctx)
    argv = _argv(ctx, data, env) + ["-DryRun"]
    if not ctx.can_run:
        return dict(common.preview(argv), line=ps_line(argv))
    game = ctx.settings().get("game_dir", "").strip()
    if not ctx.core.game_exe_present(game):
        raise ApiError(f"В папке игры нет game_scarlett_master.exe: {game}", status=409)

    def work(progress):
        lines: list = []

        def keep(line: str) -> None:
            if len(lines) < 4000:
                lines.append(line)

        progress(None, None, "Скрипт запуска проверяет настройки…")
        code = common.run_process(ctx, argv, on_line=keep, progress=progress)
        picture, summary, settings_seen, memory = None, None, {}, []
        for line in lines:
            mark = ctx.core.parse_mark(line)
            if mark is not None and line.strip().startswith("@leonida picture"):
                picture = mark
            elif line.startswith("Series ") and "F1 in the game" in line:
                summary = line.strip()
            elif re.match(r"^LEONIDA_[A-Z0-9_]+=", line):
                name, _eq, value = line.partition("=")
                settings_seen[name] = value
        starts = [i for i, line in enumerate(lines) if line.lstrip().startswith("Memory check")]
        if starts:
            memory = [line.rstrip() for line in lines[starts[-1]:] if line.strip()
                      and not line.startswith("LEONIDA_")][:40]
        return {"code": code, "ok": code == 0, "lines": lines, "picture": picture, "summary": summary,
                "settings": settings_seen, "memory": memory, "argv": argv, "line": ps_line(argv)}

    job = ctx.jobs.start("config-dry-run", work, title="Проверка без запуска")
    return {"job": job, "argv": argv, "line": ps_line(argv)}


def routes(ctx) -> dict:
    """(METHOD, "/api/config/<action>") -> handler(body: dict) -> dict. GET handlers get the query as the dict."""

    def confirmed_reset(body: dict) -> dict:
        if body.get("confirm") is not True:
            raise ApiError("Сброс настроек графики не подтверждён.", status=400)
        return reset(ctx)

    def get_command(query: dict) -> dict:
        if common.arg_bool(query, "dry", False):
            return _dry_run(ctx)
        data, env = _current(ctx)
        argv = _argv(ctx, data, env, prepare_only=common.arg_bool(query, "prepare", False))
        return {"argv": argv, "line": ps_line(argv)}

    return {
        ("GET", "/api/config/schema"): lambda _query: schema(ctx),
        ("GET", "/api/config/state"): lambda _query: full_state(ctx),
        ("POST", "/api/config/profile"): lambda body: choose_profile(ctx, common.arg_str(body, "id", max_len=40)),
        ("POST", "/api/config/option"): lambda body: set_option(
            ctx, common.arg_str(body, "id", max_len=40), body.get("value") if isinstance(body, dict) else None,
            common.arg_bool(body, "confirmed", False)),
        ("POST", "/api/config/reset"): confirmed_reset,
        ("GET", "/api/config/command"): get_command,
        ("POST", "/api/config/dry-run"): lambda _body: _dry_run(ctx),
    }


def state(ctx) -> dict:
    """This module's part of GET /api/state (under "config"): the profile and what a start would be. Cheap."""
    data, env = _current(ctx)
    described = _describe(data, env)
    return {"profile": data["profile"], "profile_name": described["profile_name"],
            "custom": data["profile"] == "custom", "summary": described["summary"], "describe": described,
            "updated": data["updated"]}
