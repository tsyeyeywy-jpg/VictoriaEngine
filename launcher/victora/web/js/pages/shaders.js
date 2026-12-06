// VICTORA Engine Launcher — page "Шейдеры", the Shader Center (owner: SHADERS; package SC-L3 of the Shader Center plan).
//
// What is ready before a start (pipelines the runtime loads by name, without compiling), the preparation with its
// pause, resume and stop, the PC's resources the governor watches, the cache's integrity and repair, and the last
// runs before and after a preparation. Every number on it comes from the backend (backend/shaders.py, SC-L2), which
// reads the runtime's own reports; where one is missing the page shows the em dash and why, never a made-up 0.
//
// What the page reads (all optional; a missing part is shown as missing):
//   GET /api/shaders/gate      {ready, needed, percent, checked_unix, stale: [driver|runtime|profile|settings],
//                              profile: {console, ray_tracing}}                                  (CONTRACT.md)
//   GET /api/shaders/overview  {available, why, stale: [..], why_of: {part: text} (or why: {part: text}),
//     identity: {now: {gpu, driver, exe: {size, mtime}, profile: {console, ray_tracing}},
//                plan: {driver, exe, profile, t16, places_id, places_len, at}},
//     plan:    <cache>\status\plan.json    {at, set, identity {t16, driver_dotted, places_id, places_len, profile},
//              exe, by_kind {vs_ps|ms_ps|ms|cs|vs: {recorded, needed, ready, todo, refused, crashed, unlisted,
//              no_translation}}, families {screen, rt: same}, derived (same), unsupported_stages,
//              estimate {seconds, jobs, basis, bytes_parts, bytes_dxcache}, held {library_names,
//              part_names, parts, parts_other_drivers}},
//     plan_summary: the backend's sums of the plan {recorded, needed, ready, todo, refused, crashed, unlisted,
//              no_translation, ...}: the five kinds plus the derived pipelines (backend/shaders.py plan_sums),
//     shaders: <cache>\status\shaders.json {state, started_unix, updated_unix, total, looked, hits, translated, failed,
//              by_stage {vertex|pixel|compute|mesh|other: {found, hits, translated, failed}}, rate_per_s, left_s,
//              translation_id},
//     warm:    <cache>\status\warm.json    {state, why, set, total|todo, done {made, refused, crashed, hung,
//              outside_part}, rate_30s, rate_session, left_s, left_basis, processes {running, allowed, asked,
//              limited_by}, commit_left_mb, disk {cache_free_mb, dxcache_free_mb}, started_unix, updated_unix,
//              elapsed_s},
//     check:   <cache>\status\check.json   {at, groups {name: {files, bytes, ok, damaged, outdated, torn_bytes,
//              reasons}}, deep {loaded, failed, files_that_removed_the_device}, damaged_bytes?, outdated_bytes?},
//     library: host-pipelines.meta.json   {driver, bytes, saved_unix, names},
//     sizes:   {translations, library, parts {this_driver, other_drivers}, session_parts, lists, dxcache: each
//              {files, bytes} or bytes; lists may say {created, drawn}; scanned_unix},
//     resources: {sample (hardware.latest()), cache_disk, dxcache_disk: common.disk_usage {path, total_mb, free_mb}
//              (a `drive` letter is read first when there is one)},
//     governor: {state, why, jobs_allowed}, session: {mode, rt, jobs, until_minutes, started, ended, ended_how,
//              totals {pipelines, shaders}, done {pipelines, made, refused, crashed, hung}}, warm_library: bool?,
//              full: {pipelines, seconds, bytes_cache, bytes_dxcache}?, can: {full, rt: bool}?, can_why: {..}?}
//   GET /api/shaders/runs      {runs: [history entries: when, profile_name, console, describe, prepared {mode,
//                              ready, needed}, scene {...}, pipelines {...}, phases {scene}, memory_lows {...}]}
//                              (while that route is missing: GET /api/runner/history, the same entries)
//   POST /api/shaders/plan {}, /check {deep}, /repair {confirm}, /prune {confirm}   -> {job} | preview
//   POST /api/shaders/prepare {mode, rt, jobs, until_minutes}  -> started | preview, with {mode (the one that runs),
//                              asked_mode, rt, notes: [what the start could not carry]}; 503 while a mode cannot run
//   POST /api/shaders/pause, /resume, /cancel {}, /jobs {n}
//   events: "shaders" {state, why, jobs_allowed} (the governor), "run", "sample", "state".
//
// The page imports nothing and touches no global: everything comes in ctx (CONTRACT.md "A page module").

const NB = " ";
const DASH = "—";
const JOBS_MIN = 1;
const JOBS_MAX = 14;
const POLL_MS = 2000;           // the overview again, while a preparation runs (the status files change once a second)
const FRESH_S = 10;             // a status file not rewritten for this long is not a running process's

const MODES = {
  precompile: {
    label: "Предкомпиляция шейдеров",
    short: "Предкомпиляция",
    hint: "Перевод всех шейдеров игры и сборка конвейеров, с которыми рисовали прошлые запуски этого профиля, "
      + "и тех, что пришлось собирать в игре.",
  },
  full: { label: "Полная подготовка графики", short: "Полная" },
};
const MODE_SHORT = { quick: "Быстрый", none: "Быстрый", precompile: "Предкомпиляция", used: "Предкомпиляция",
  full: "Полная" };
const UNTIL = [
  { value: "0", label: "без ограничения" }, { value: "60", label: "1 ч" }, { value: "120", label: "2 ч" },
  { value: "240", label: "4 ч" },
];

const KIND_ROWS = [
  { id: "vs_ps", of: "by_kind", label: "Графические (вершинный + пиксельный)" },
  { id: "screen", of: "families", label: "из них полноэкранные проходы", sub: true },
  { id: "ms_ps", of: "by_kind", label: "Mesh (mesh + пиксельный)" },
  { id: "ms", of: "by_kind", label: "Mesh без пиксельного" },
  { id: "vs", of: "by_kind", label: "Вершинный без пиксельного" },
  { id: "cs", of: "by_kind", label: "Вычислительные" },
  { id: "rt", of: "families", label: "из них трассировка лучей (по именам программ)", sub: true },
  { id: "derived", of: "derived", label: "Производные (другие форматы целей, маска сэмплов)" },
];
const TOP_KINDS = ["vs_ps", "ms_ps", "ms", "cs", "vs"];
const STAGE_ROWS = [
  { id: "vertex", label: "Вершинные" }, { id: "pixel", label: "Пиксельные" },
  { id: "compute", label: "Вычислительные" }, { id: "mesh", label: "Mesh" },
  { id: "other", label: "Другие стадии консоли" },
];
const CHECK_GROUPS = [
  { id: "translations", label: "Переведённые шейдеры" },
  { id: "book_shaders", label: "Шейдеры, записанные запусками" },
  { id: "book_pipelines", label: "Конвейеры, записанные запусками" },
  { id: "lists", label: "Списки прошлых запусков" },
  { id: "library", label: "Библиотека конвейеров" },
  { id: "parts", label: "Части подготовки" },
  { id: "session_parts", label: "Сессионные части игры" },
];
const CHECK_REASONS = {
  torn: "оборванный хвост", blake3: "не сходится контрольная сумма", hash: "не сходится контрольная сумма",
  meta: "не сходится с описанием", zero_pages: "пустые страницы по 4 КБ", refused: "устройство отказало",
  device_removed: "видеокарта сбросилась при загрузке", parse: "не читается", misframed: "сбита разметка записей",
  missing_shader: "ссылается на отсутствующий шейдер", decode: "не распаковывается", vsh2: "не сходится контрольная сумма",
  driver: "другой драйвер", old_driver: "прежний драйвер", translator: "старая версия переводчика",
  unreferenced: "на них никто не ссылается", tmp: "оставшиеся временные файлы",
};
const STALE_WORDS = { driver: "другом драйвере", profile: "другом профиле", runtime: "другой сборке рантайма",
  settings: "другом наборе настроек" };
const BASIS_WORDS = { "warm-times": "по прошлым сборкам на этом драйвере", "session-median": "по медиане этой сборки" };
const WARM_ACTIVE = ["planning", "running", "pausing", "paused", "cancelling"];
const SET_WORDS = { used: "конвейеры прошлых запусков профиля", missed: "собранные в игре", derived: "производные",
  full: "все записанные конвейеры", rt: "профиль с трассировкой лучей" };

const TEXT = {
  subtitle: "Перевод шейдеров игры и сборка конвейеров (PSO) до запуска, проверка и восстановление кэша. Все числа — "
    + "из файлов кэша и отчётов рантайма на этом ПК.",
  emptyTitle: "Готовность ещё не проверялась",
  emptyText: "Рантайм посчитает по файлам кэша, что готово для этой видеокарты, драйвера и профиля: без компиляции, "
    + "игра не запускается.",
  gameCheck: "Игра запущена: проверка откроет видеокарту — дождитесь конца игры.",
  gameChange: "Игра запущена: кэш нельзя менять, пока она работает.",
  gamePrepare: "Игра запущена: подготовить шейдеры можно после её закрытия.",
  preparing: "Идёт подготовка шейдеров: дождитесь её конца или остановите её.",
  preparingElsewhere: "Идёт подготовка шейдеров не из этого лаунчера: дождитесь её конца.",
  starting: "Идёт запуск игры.",
  startingPrepare: "Идёт запуск игры: подготовить шейдеры отдельно можно после её закрытия.",
  partsOff: "Подготовка сейчас кладёт конвейеры только в кэш драйвера NVIDIA. Найдёт ли их там игра, проверить нельзя "
    + "(02.12.2026 игра с драйвером 610.88 собирала многие из них заново; причина не установлена), поэтому они не "
    + "входят в «Готово».",
  rtHint: "Трассировка меняет перевод части шейдеров: это отдельный набор, собираются только изменившиеся конвейеры. "
    + "Замер на другом ПК (RTX 4060 Ti): перевод 96 с, 4 873 конвейера за 10 мин; на этом ПК не измерялось. "
    + "Включается трассировка только на странице «Графика».",
  jobsHint: "Каждый процесс берёт 0,3–0,9 ГБ выделяемой памяти; при нехватке их станет меньше сами.",
  pause: "Пауза: новые конвейеры не берутся; процессы дособирают текущий (обычно секунды, самый долгий измеренный — "
    + "48 с) и записывают свои части. Память освобождается.",
  translating: "Перевод шейдеров на паузу не ставится: его можно остановить — переведённое сохраняется сразу и "
    + "повторно не переводится.",
  stopTitle: "Остановить подготовку?",
  stopText: "Собранное сохранено: каждый процесс записывает свою часть каждые 10 конвейеров. В следующий раз "
    + "подготовка продолжится с того же места.",
  rules: "Раз в секунду: меньше 4 ГБ для выделения — меньше процессов; меньше 2 ГБ дольше 10 с — пауза; меньше 1,2 ГБ "
    + "— остановка. GPU 87 °C и выше — пауза до 80 °C (порог лаунчера: сборка нагружает процессор, а не видеокарту). "
    + "Меньше 3 ГБ на диске кэша или 5 ГБ на диске кэша драйвера — пауза. Файл подкачки, драйвер и настройки Windows "
    + "лаунчер не меняет.",
  cpuTemp: "Windows не сообщает её без стороннего драйвера, а лаунчер такие драйверы не ставит. Процессы сборки "
    + "работают с самым низким приоритетом.",
  checkHint: "Читает файлы кэша и сверяет контрольные суммы; ничего не меняет.",
  limit: "Проверка ловит испорченные и чужие файлы. Целый, но неверно работающий шейдер она не найдёт: это задача "
    + "тестов переводчика.",
  inGameNote: "Конвейеры, собранные в игре, записаны и войдут в следующую подготовку первыми.",
  compareNote: "Сравнивайте один участок игры при одних настройках: у каждого запуска указан профиль.",
  noSc8: "этот запуск такого счёта не записал: он появится с обновлением рантайма",
  noRun: "запусков игры из этого лаунчера ещё не было",
  noBackend: "лаунчер не прислал сведений о кэше",
  noRuns: "лаунчер не прислал историю запусков",
  noPlan: "появится после проверки готовности",
  noShaders: "отчёта о переводе ещё нет: рантайм пишет его при подготовке шейдеров",
  noSizes: "размеры переводов и кэша драйвера берутся из проверки кэша на странице «Инструменты»: нажмите там "
    + "«Проверить кэш»",
  noLibrary: "файла библиотеки конвейеров сейчас нет",
  dxcacheOnly: "только для сведения; лаунчер его не трогает",
  noSample: "замеров ПК пока нет",
  noCheck: "проверка целостности ещё не запускалась",
  noEta: "оценка появится после первой сборки на этом драйвере",
};

const UNAVAILABLE = [
  {
    title: "DXR: Ray Tracing State Objects, DXR-библиотеки, таблицы шейдеров (SBT), шейдеры Ray Generation, Closest "
      + "Hit, Any Hit и Miss",
    reason: "игра их не использует: лучи она трассирует сама, вычислительными шейдерами по структурам BVH консоли; "
      + "они входят в строку «трассировка лучей».",
  },
  {
    title: "BLAS и TLAS",
    reason: "их строит и обновляет сама игра во время игры, в своей памяти, из загружаемой геометрии; статические "
      + "приходят готовыми в данных игры и распаковываются её же программами. Построить их заранее правильно нельзя.",
  },
  { title: "Amplification, hull, domain, geometry", reason: null },
  {
    title: "Конвейеры DLSS",
    reason: "их создаёт библиотека NVIDIA при первом кадре с DLSS; рантайму готовить нечего.",
  },
  {
    title: "Освещение, тени, отражения, материалы, постобработка",
    reason: "отдельно не считаются: делить шейдеры по назначению можно только угадывая по именам. Все они входят в "
      + "виды выше.",
  },
  {
    title: "Конвейеры, которые игра ещё не создавала",
    reason: "их пары шейдеров и состояние известны только из вызовов игры. Запуск записывает их, следующая подготовка "
      + "собирает.",
  },
];

// ------------------------------------------------------------------ small helpers (no DOM)

function known(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/** The value when it is a plain object, else null. */
function obj(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

/** The value when it is a plain object, else {} (to read fields of something that may be missing). */
function o(value) {
  return obj(value) || {};
}

/** The first argument that is a finite number, else null. */
function first(...values) {
  for (const value of values) {
    if (known(value)) {
      return value;
    }
  }
  return null;
}

/** The sum of the arguments that are finite numbers; null when none is. */
function total(...values) {
  let sum = 0;
  let any = false;
  for (const value of values) {
    if (known(value)) {
      sum += value;
      any = true;
    }
  }
  return any ? sum : null;
}

/** The first argument that is a non-empty text, else null. */
function words(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

/** Bytes of a size that is a number or {bytes}. */
function bytesOf(value) {
  return known(value) ? value : first(o(value).bytes);
}

/** NVIDIA's own number of a driver from Windows' ("32.0.16.1088" is 610.88), as core.nvidia_driver says it. */
function driverName(version) {
  const text = words(version);
  if (!text) {
    return null;
  }
  const parts = text.split(".");
  if (parts.length === 4) {
    const digits = parts.slice(-2).join("");
    if (/^\d{5,}$/.test(digits)) {
      return `${digits.slice(-5, -2)}.${digits.slice(-2)}`;
    }
  }
  return text;
}

/** The drive letter of a disk entry: its `drive`, else the first letters of its `path` (common.disk_usage). */
function driveOf(disk) {
  const d = disk && typeof disk === "object" ? disk : {};
  const named = words(d.drive);
  if (named) {
    return named;
  }
  const path = words(d.path);
  return path && /^[A-Za-z]:/.test(path) ? path.slice(0, 2).toUpperCase() : null;
}

function unixNow() {
  return Date.now() / 1000;
}

/** Whether a status file with this updated_unix was written by a process that still runs (the backend's _fresh:
 *  rewritten in the last 10 s, and not dated more than 5 s ahead). */
function fresh(updated) {
  const age = known(updated) ? unixNow() - updated : null;
  return age !== null && age >= -5 && age < FRESH_S;
}

// ------------------------------------------------------------------ the page

export default {
  id: "shaders",
  title: "Шейдеры",
  icon: "layers",
  order: 25,

  async mount(el, ctx) {
    const { ui, fmt, api } = ctx;
    const { h } = ui;

    /** Stat tiles side by side, at least `min` wide, stretched over the row (a few tiles do not leave empty
     *  columns on a wide screen, which ui.grid's auto-fill would). */
    const statGrid = (min, ...children) => h("div", { class: "sc-stats", style: { "--sc-min": min } }, children);

    // What the page knows; each load replaces a part of it, then everything is shown again.
    const data = {
      ov: null, ovError: null, gate: null, gateError: null, runs: null, runsError: null, sample: undefined,
      governor: null,
    };
    let liveRun = null;           // the last "run" event (the shell's state may be older)
    let loading = null;           // the overview's request in flight
    let loadAgain = false;
    const choice = { mode: "precompile", rt: false, jobs: null, until: "0", jobsTouched: false };
    // The options the backend refused with 503 on this page (its reason), until the page is opened again.
    const refusedOption = { full: null, rt: null };
    let startNotes = null;        // {notes, at}: what the last start could not carry, said while it runs

    // ---------------------------------------------------------------- what runs now

    function stateNow() {
      return o(ctx.state());
    }

    /** What this launcher's start is doing, and whether a game runs (from here or elsewhere). */
    function phase() {
      const runner = o(stateNow().runner);
      const run = o(liveRun || runner.run);
      const busy = Boolean(run.busy);
      const kind = busy ? run.kind : null;
      const stage = run.stage || null;
      const preparing = kind === "prepare" || (kind === "play" && (stage === "shaders" || stage === "pipelines"));
      const starting = kind === "play" && (!stage || stage === "check" || stage === "build");
      const game = (kind === "play" && !preparing && !starting) || Boolean(runner.other_game);
      return { busy, kind, stage, preparing, starting, game };
    }

    /** Why an action that opens the card or changes the cache cannot run now; null when it can. A preparation the
     *  page sees in the cache's status files (a live warm, a running translation: from another launcher or the
     *  script) blocks as this launcher's own does, as the backend refuses it then (409). */
    function blocked(kind) {
      const now = phase();
      if (now.game) {
        return kind === "check" ? TEXT.gameCheck : kind === "prepare" ? TEXT.gamePrepare : TEXT.gameChange;
      }
      if (now.preparing || obj(ov().preparing)) {
        return TEXT.preparing;
      }
      if (warmActive() || translating()) {
        return TEXT.preparingElsewhere;
      }
      if (now.starting) {
        return kind === "prepare" ? TEXT.startingPrepare : TEXT.starting;
      }
      return null;
    }

    function ov() {
      return o(data.ov);
    }

    /** Why a part of the overview is missing: the backend's own words first. */
    function whyOf(part, fallback) {
      if (data.ovError) {
        return TEXT.noBackend;
      }
      const reasons = o(ov().why_of || (obj(ov().why) ? ov().why : null));
      return words(reasons[part]) || fallback;
    }

    function plan() {
      return obj(ov().plan);
    }

    function warm() {
      return obj(ov().warm);
    }

    function shadersStatus() {
      return obj(ov().shaders);
    }

    function check() {
      return obj(ov().check);
    }

    /** Whether warm.json is a running warm's: an active state rewritten in the last 10 s, unless the backend, which
     *  also asks whether its process lives (overview.warm_summary.active), says it is not. */
    function warmActive() {
      const w = warm();
      if (o(ov().warm_summary).active === false) {
        return false;
      }
      return Boolean(w && WARM_ACTIVE.includes(w.state) && fresh(w.updated_unix));
    }

    /** Whether shaders.json is a running translation's (the backend's overview.shaders_summary.active the same way). */
    function translating() {
      const s = shadersStatus();
      if (o(ov().shaders_summary).active === false) {
        return false;
      }
      return Boolean(s && s.state === "running" && fresh(s.updated_unix));
    }

    /** The profile in words: "Series S", "Series X с трассировкой лучей". */
    function profileWords(profile) {
      const p = obj(profile);
      if (!p || !p.console) {
        return null;
      }
      const rt = p.ray_tracing === true || p.rt === true;
      return `${fmt.consoleName(p.console)}${rt ? " с трассировкой лучей" : ""}`;
    }

    function currentProfile() {
      const identity = o(o(ov().identity).now);
      if (obj(identity.profile)) {
        return identity.profile;
      }
      const describe = o(o(stateNow().config).describe);
      return describe.console ? { console: describe.console, ray_tracing: describe.ray_tracing === true } : null;
    }

    function driverNow() {
      const identity = o(o(ov().identity).now);
      if (words(identity.driver)) {
        return driverName(identity.driver);
      }
      const facts = o(o(stateNow().hardware).facts);
      const cards = Array.isArray(facts.gpus) ? facts.gpus.filter((c) => obj(c) && words(c.name)) : [];
      const nvidia = cards.filter((c) => /nvidia|geforce/i.test(c.name));
      const card = (nvidia[0] || cards[0]);
      return card ? driverName(card.driver) : null;
    }

    function gpuNow() {
      const identity = o(o(ov().identity).now);
      if (words(identity.gpu)) {
        return identity.gpu;
      }
      const facts = o(o(stateNow().hardware).facts);
      const cards = Array.isArray(facts.gpus) ? facts.gpus.filter((c) => obj(c) && words(c.name)) : [];
      const nvidia = cards.filter((c) => /nvidia|geforce/i.test(c.name));
      return (nvidia[0] || cards[0] || {}).name || null;
    }

    function planDriver() {
      const p = plan();
      return driverName(words(o(o(ov().identity).plan).driver, o(p && p.identity).driver_dotted,
        o(p && p.identity).driver));
    }

    /** The stale words of the gate and the overview, both. */
    function staleList() {
      const list = [];
      for (const word of [...(Array.isArray(o(data.gate).stale) ? data.gate.stale : []),
        ...(Array.isArray(ov().stale) ? ov().stale : [])]) {
        if (STALE_WORDS[word] && !list.includes(word)) {
          list.push(word);
        }
      }
      return list;
    }

    /** A kind's numbers in the plan: by_kind[id], families[id] or derived. */
    function kindOf(row) {
      const p = plan();
      if (!p) {
        return null;
      }
      if (row.of === "derived") {
        return obj(p.derived);
      }
      return obj(o(p[row.of])[row.id]);
    }

    /** The plan's totals, as the backend counts them (overview.plan_summary, the same sums the gate gives): the five
     *  kinds plus the derived pipelines, which the plan counts apart from the kinds; the families (screen, rt) are
     *  parts of the kinds and are not added. Summed here by that same rule only when the backend sent no summary. */
    function planTotals() {
      const keys = ["recorded", "needed", "ready", "todo", "refused", "crashed", "unlisted", "no_translation"];
      const summary = obj(ov().plan_summary);
      if (summary) {
        const out = Object.fromEntries(keys.map((key) => [key, first(summary[key])]));
        return keys.some((key) => known(out[key])) ? out : null;
      }
      const p = plan();
      if (!p) {
        return null;
      }
      const rows = TOP_KINDS.map((id) => obj(o(p.by_kind)[id])).filter(Boolean);
      if (obj(p.derived)) {
        rows.push(p.derived);
      }
      if (!rows.length) {
        return null;
      }
      const sum = (key) => total(...rows.map((r) => r[key]));
      return Object.fromEntries(keys.map((key) => [key, sum(key)]));
    }

    /** What the next start needs and has: the gate's numbers (CONTRACT.md), else the plan's sums; never re-summed
     *  here when the backend has them, so that every tile shows the same counts. */
    function readiness() {
      const gate = o(data.gate);
      const sums = planTotals() || {};
      const ready = first(gate.ready, sums.ready);
      const needed = first(gate.needed, sums.needed);
      const todo = first(gate.todo, sums.todo);
      let percent = first(gate.percent);
      if (percent === null && known(ready) && known(needed) && needed > 0) {
        percent = (100 * ready) / needed;
      }
      const checked = first(gate.checked_unix, o(plan()).at);
      return { ready, needed, todo, percent, checked,
        profile: obj(gate.profile) || o(plan() && plan().identity).profile };
    }

    // ---------------------------------------------------------------- loading

    async function loadOverview() {
      if (loading) {
        loadAgain = true;
        return loading;
      }
      loading = (async () => {
        try {
          do {
            loadAgain = false;
            const [overview, gate] = await Promise.allSettled([
              api.get("/api/shaders/overview", null, { signal: ctx.signal }),
              api.get("/api/shaders/gate", null, { signal: ctx.signal }),
            ]);
            if (ctx.signal.aborted) {
              return;
            }
            if (overview.status === "fulfilled") {
              data.ov = obj(overview.value) || {};
              data.ovError = null;
            } else if (!overview.reason || !overview.reason.aborted) {
              data.ovError = overview.reason;
            }
            if (gate.status === "fulfilled") {
              data.gate = obj(gate.value) || {};
              data.gateError = null;
            } else if (!gate.reason || !gate.reason.aborted) {
              data.gateError = gate.reason;
            }
          } while (loadAgain && !ctx.signal.aborted);
          render();
        } finally {
          loading = null;
        }
      })();
      return loading;
    }

    /** The runs: the Shader Center's comparison rows, else (a backend without that route yet) the runner's own
     *  history, which holds the same status blocks (CONTRACT.md: GET /api/runner/history). */
    async function loadRuns() {
      const listOf = (answer) => (Array.isArray(answer) ? answer : (Array.isArray(o(answer).runs) ? answer.runs : []));
      try {
        try {
          data.runs = listOf(await api.get("/api/shaders/runs", null, { signal: ctx.signal }));
        } catch (err) {
          if (!err || (err.status !== 404 && err.status !== 503)) {
            throw err;
          }
          data.runs = listOf(await api.get("/api/runner/history", { limit: 50 }, { signal: ctx.signal }));
        }
        data.runsError = null;
      } catch (err) {
        if (err && err.aborted) {
          return;
        }
        data.runsError = err;
      }
      if (!ctx.signal.aborted) {
        renderRuns();
      }
    }

    // ---------------------------------------------------------------- actions

    function message(err) {
      return err && err.message ? String(err.message) : String(err || "Неизвестная ошибка.");
    }

    /** The backend's notes on a start (what its command could not carry), as texts. */
    function notesOf(answer) {
      return Array.isArray(o(answer).notes) ? answer.notes.map((note) => words(note)).filter(Boolean) : [];
    }

    /** In preview mode (--no-run) nothing starts: the dialog shows the command that would have run. */
    function showPreview(answer, what) {
      const line = (answer.would_run || []).map((word) => (/\s/.test(word) ? `"${word}"` : word)).join(" ");
      return ui.modal({
        title: "Режим просмотра",
        icon: "eye",
        class: "page-shaders-dialog",
        body: [
          h("p", {}, `${what}: лаунчер открыт с --no-run. Была бы выполнена команда:`),
          h("pre", { class: "sc-command selectable" }, line || DASH),
          ...notesOf(answer).map((note) => h("p", { class: "sc-note" }, note)),
        ],
        actions: [{ label: "Понятно", kind: "primary", value: true, autofocus: true }],
      }).open();
    }

    /** A POST that the backend may refuse with 503 while the runtime cannot do it yet: said as a warning. */
    async function post(path, body) {
      try {
        return await api.post(path, body || {});
      } catch (err) {
        if (err && err.status === 503) {
          ctx.toast(message(err), "warn", { timeout: 9000 });
          return null;
        }
        throw err;
      }
    }

    /** A job of the backend (plan, check, repair, prune), followed on `bar` until it ends. */
    async function runJob(path, body, what, bar) {
      const answer = await post(path, body);
      if (!answer) {
        return;
      }
      if (answer.preview) {
        await showPreview(answer, what);
        return;
      }
      if (typeof answer.job === "string") {
        const job = await bar.follow(answer.job);
        if (job.state === "done") {
          const result = o(job.result);
          ctx.toast(words(result.text, job.text) || `${what}: готово.`, "ok");
        } else if (job.state === "cancelled") {
          ctx.toast(`${what}: отменено.`, "info");
        } else if (job.state === "failed") {
          ctx.toast(job.error || `${what}: не удалось.`, "bad");
        }
      }
      await loadOverview();
    }

    function chosenJobs() {
      return Math.max(JOBS_MIN, Math.min(JOBS_MAX, Math.round(first(choice.jobs, defaultJobs()) || 1)));
    }

    /** The runtime's own default when nothing else is known: two thirds of the logical processors (warm.rs). */
    function defaultJobs() {
      const session = o(ov().session);
      const asked = first(session.jobs, o(o(warm()).processes).asked);
      if (asked !== null) {
        return asked;
      }
      const threads = first(o(o(stateNow().hardware).facts).threads);
      return threads !== null ? Math.floor((threads * 2) / 3) : 4;
    }

    async function startPrepare(mode, resume) {
      const why = blocked("prepare") || (mode === "full" ? optionOff("full") : null);
      if (why) {
        ctx.toast(why, "warn", { timeout: 9000 });
        return;
      }
      const jobs = chosenJobs();
      const until = Number(choice.until) || 0;
      const rt = Boolean(choice.rt) && !optionOff("rt");
      const lines = [
        `${MODES[mode] ? MODES[mode].label : mode}.`,
        `Процессов сборки: ${jobs}${until ? `, не дольше ${UNTIL.find((u) => u.value === String(until)).label}` : ""}.`,
      ];
      if (rt) {
        lines.push("Затем отдельно — профиль с трассировкой лучей.");
      }
      lines.push("Пока идёт подготовка, игру отсюда не запустить; подготовку можно поставить на паузу или "
        + "остановить — собранное сохраняется.");
      const yes = await ctx.confirm({
        title: resume ? "Продолжить подготовку?" : "Начать подготовку?",
        text: lines.join("\n\n"),
        confirmLabel: resume ? "Продолжить" : "Подготовить",
        icon: "layers",
      });
      if (!yes) {
        return;
      }
      let answer;
      try {
        answer = await api.post("/api/shaders/prepare", { mode, rt, jobs, until_minutes: until });
      } catch (err) {
        if (!err || err.status !== 503) {
          throw err;
        }
        // The backend checks the mode first, then the ray-traced pass: the refusal is the first asked of these.
        const option = mode === "full" ? "full" : (rt ? "rt" : null);
        if (option) {
          refusedOption[option] = message(err);
          renderPrepare();
        }
        ctx.toast(message(err), "warn", { timeout: 12000 });
        return;
      }
      answer = o(answer);
      if (answer.preview) {
        await showPreview(answer, "Подготовка не запускалась");
        return;
      }
      // The mode that runs is the backend's: a start that cannot carry the one asked runs another, and says so.
      const ran = MODES[answer.mode] ? answer.mode : mode;
      const notes = notesOf(answer);
      if (answer.asked_mode && answer.mode && answer.mode !== answer.asked_mode && !notes.length) {
        notes.push(`Идёт ${MODES[ran].label.toLowerCase()}, а не ${(MODES[answer.asked_mode]
          ? MODES[answer.asked_mode].label : answer.asked_mode).toLowerCase()}: команда запуска не передала режим.`);
      }
      startNotes = notes.length ? { notes, at: unixNow() } : null;
      ctx.toast(`${MODES[ran].label}: подготовка началась.`, "ok");
      for (const note of notes) {
        ctx.toast(note, "warn", { timeout: 12000 });
      }
      await ctx.refresh().catch(() => null);
      await loadOverview();
    }

    /** Why an option of the preparation (full, rt) cannot be chosen now; null when it can. */
    function optionOff(option) {
      if (option === "rt" && o(currentProfile()).ray_tracing === true) {
        return "Профиль уже с трассировкой лучей: отдельный заход не нужен.";
      }
      const can = o(ov().can);
      if (can[option] === false) {
        return words(o(ov().can_why)[option], o(ov().why_of)[option], refusedOption[option])
          || "лаунчер сообщил, что сейчас это недоступно, но не назвал причину";
      }
      return can[option] === true ? null : refusedOption[option];
    }

    async function control(what, body) {
      const answer = await post(`/api/shaders/${what}`, body || {});
      if (answer && answer.preview) {
        await showPreview(answer, "Ничего не изменилось");
      }
      await loadOverview();
    }

    async function stopPrepare() {
      const inPlay = phase().kind === "play";
      const w = o(warm());
      const done = warmDone(w);
      const all = warmTotal(w);
      const yes = await ctx.confirm({
        title: inPlay ? "Пропустить остаток подготовки?" : TEXT.stopTitle,
        text: inPlay
          ? (known(done) && known(all) ? `Готово ${fmt.int(done)} из ${fmt.int(all)}; остальные будут собираться в игре.`
            : "Остальные конвейеры будут собираться в игре.")
          : TEXT.stopText,
        confirmLabel: inPlay ? "Пропустить" : "Остановить",
        danger: true,
      });
      if (yes) {
        await control("cancel");
      }
    }

    // ---------------------------------------------------------------- frame: header

    const prepareBtn = ui.button({
      label: "Подготовить", icon: "layers", kind: "primary", onClick: () => startPrepare(choice.mode, false),
    });
    el.append(ui.pageHeader({ title: "Центр шейдеров", subtitle: TEXT.subtitle, actions: prepareBtn }));
    const topBanners = h("div", { class: "sc-banners" });
    el.append(topBanners);

    /** A bar that follows a job of the backend; hidden when none runs. */
    function jobBar() {
      const bar = ui.progress({ size: "s" });
      let jobId = null;
      const cancel = ui.button({
        label: "Отменить", icon: "x", kind: "ghost", size: "s",
        onClick: () => (jobId ? api.post(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {}) : null),
      });
      const root = h("div", { class: "sc-job", hidden: true }, h("div", { class: "sc-job__bar" }, bar), cancel);
      root.follow = (id) => {
        jobId = id;
        root.hidden = false;
        bar.set({ label: "Запуск…", value: null, text: "" });
        return ctx.trackJob(id, (job) => {
          const share = known(job.done) && known(job.total) && job.total > 0 ? job.done / job.total : null;
          bar.set({ label: job.cancel_requested ? "Отменяется…" : (job.text || job.title || "Выполняется…"),
            value: share, text: share !== null ? fmt.share(share) : "" });
          cancel.setDisabled(Boolean(job.cancel_requested));
        }).then((job) => {
          if (jobId === id) {
            jobId = null;
            root.hidden = true;
          }
          return job;
        });
      };
      return root;
    }

    // ---------------------------------------------------------------- 1. Готовность

    const readyStat = ui.stat({ label: "Готово к игре", unit: "%", size: "xl", tone: "gradient" });
    const leftStat = ui.stat({ label: "Осталось собрать", size: "l" });
    const shadersStat = ui.stat({ label: "Шейдеры переведены", size: "l" });
    const diskStat = ui.stat({ label: "Кэш на диске", size: "l" });
    const readyEmpty = h("div", { class: "sc-empty" });
    const readyBanners = h("div", { class: "sc-banners" });
    const identityBox = h("div", { class: "sc-identity" });
    const planJob = jobBar();
    const planBtn = ui.button({
      label: "Проверить готовность", icon: "refresh", kind: "secondary", size: "s",
      onClick: () => runJob("/api/shaders/plan", {}, "Проверка готовности", planJob),
    });
    const readyCard = ui.card({ class: "sc-ready" },
      readyBanners, readyEmpty, planJob,
      statGrid("13rem", readyStat, leftStat, shadersStat, diskStat),
      identityBox);
    el.append(ui.section({ title: "Готовность", actions: planBtn }, readyCard));

    function renderReadiness() {
      const p = plan();
      const r = readiness();
      const noCheck = r.checked === null && !p;
      const reason = data.ovError && data.gateError ? TEXT.noBackend : TEXT.emptyTitle;
      const profile = profileWords(r.profile) || profileWords(currentProfile());

      // The share ready: floored, so that 99.6 % is not shown as 100.
      const percent = known(r.percent) ? Math.floor(r.percent * 10) / 10 : null;
      readyStat.set({
        value: known(percent) ? fmt.num(percent, Number.isInteger(percent) ? 0 : 1) : null,
        hint: known(r.ready) && known(r.needed)
          ? `${fmt.int(r.ready)} из ${fmt.int(r.needed)} конвейеров профиля «${profile || DASH}» игра загрузит по `
            + "имени, без компиляции"
          : "",
        why: reason,
        tone: "gradient",
      });

      const todo = first(r.todo, known(r.needed) && known(r.ready) ? r.needed - r.ready : null);
      const eta = estimateText();
      leftStat.set({
        value: known(todo) ? fmt.int(todo) : null,
        unit: known(todo) ? fmt.plural(todo, "конвейер", "конвейера", "конвейеров") : "",
        hint: known(todo) ? (todo === 0 ? "всё нужное профилю готово" : (eta || TEXT.noEta)) : "",
        why: noCheck ? TEXT.noPlan : whyOf("plan", TEXT.noPlan),
        tone: known(todo) && todo > 0 ? "warn" : null,
      });

      const s = shadersStatus();
      const cached = s ? total(s.hits, s.translated) : null;
      const all = s ? first(s.total) : null;
      shadersStat.set({
        // «{cached} из {total}»: the total as the unit, so that it wraps under the number in a narrow tile.
        value: known(cached) && known(all) ? fmt.int(cached) : null,
        unit: known(cached) && known(all) ? `из ${fmt.int(all)}` : "",
        hint: s ? [
          known(s.failed) ? `не переводятся: ${fmt.int(s.failed)}` : null,
          translating() && known(s.looked) ? `перевод идёт: просмотрено ${fmt.int(s.looked)}` : null,
        ].filter(Boolean).join(" · ") : "",
        why: whyOf("shaders", TEXT.noShaders),
      });

      const sizes = cacheSizes();
      diskStat.set({
        value: known(sizes.total) ? fmt.bytes(sizes.total) : null,
        hint: known(sizes.total) ? diskHint(sizes) : "",
        why: whyOf("sizes", TEXT.noSizes),
      });

      readyEmpty.replaceChildren();
      if (noCheck) {
        const why = blocked("check");
        readyEmpty.append(ui.emptyState({
          icon: "layers", compact: true, title: TEXT.emptyTitle,
          text: why || TEXT.emptyText,
        }));
      }
      planBtn.setDisabled(Boolean(blocked("check")));
      planBtn.title = blocked("check") || "Посчитать готовность по файлам кэша: без компиляции, игра не запускается.";

      renderReadyBanners();
      renderIdentity();
    }

    /** «≈ 12 мин при 10 процессах» from the plan's estimate; null without one. */
    function estimateText() {
      const p = plan();
      const estimate = o(p && p.estimate);
      const seconds = first(estimate.seconds);
      if (!known(seconds) || estimate.basis === "none") {
        return null;
      }
      const jobs = first(estimate.jobs);
      const basis = BASIS_WORDS[estimate.basis];
      return `≈ ${fmt.duration(seconds)}${known(jobs) ? ` при ${fmt.count(jobs, "процессе", "процессах", "процессах")}`
        : ""}${basis ? ` (${basis})` : ""}`;
    }

    function renderReadyBanners() {
      readyBanners.replaceChildren();
      const stale = staleList();
      const oldDriver = planDriver();
      const newDriver = driverNow();
      const driverChanged = stale.includes("driver") && oldDriver && newDriver && oldDriver !== newDriver;
      const r = readiness();
      if (driverChanged) {
        readyBanners.append(ui.banner({
          kind: "warn", title: "Драйвер сменился",
          text: `Драйвер сменился (${oldDriver} → ${newDriver}). Конвейеры прежнего драйвера этому не подходят и `
            + `соберутся заново${known(r.needed) ? ` (≈ ${fmt.int(r.needed)})` : ""}. Переведённые шейдеры остаются; `
            + "прежняя библиотека сохранена на случай отката драйвера.",
        }));
      }
      const rest = stale.filter((word) => !(driverChanged && word === "driver"));
      if (rest.length) {
        const checkWhy = blocked("check");
        readyBanners.append(ui.banner({
          kind: "warn",
          text: `Проверка была при ${fmt.list(rest.map((word) => STALE_WORDS[word]))}: числа ниже могут быть `
            + "неточными.",
          actions: ui.button({
            label: "Проверить", icon: "refresh", size: "s", kind: "secondary", disabled: Boolean(checkWhy),
            title: checkWhy || undefined,
            onClick: () => runJob("/api/shaders/plan", {}, "Проверка готовности", planJob),
          }),
        }));
      }
      if (partsOff()) {
        readyBanners.append(ui.banner({ kind: "info", text: TEXT.partsOff }));
      }
    }

    /** Whether the preparation puts its pipelines only into the driver's cache (no library parts). */
    function partsOff() {
      const view = ov();
      if (typeof view.warm_library === "boolean") {
        return !view.warm_library;
      }
      if (typeof view.parts_enabled === "boolean") {
        return !view.parts_enabled;
      }
      const outside = first(o(o(warm()).done).outside_part);
      return known(outside) && outside > 0;
    }

    function renderIdentity() {
      const p = plan();
      const now = o(o(ov().identity).now);
      const then = o(o(ov().identity).plan);
      const planIdentity = o(p && p.identity);
      const driver = driverNow();
      const oldDriver = planDriver();
      const profileNow = profileWords(currentProfile());
      const profileThen = profileWords(obj(then.profile) || planIdentity.profile);
      const exe = obj(now.exe);
      const exeThen = obj(then.exe) || obj(p && p.exe);
      const t16 = words(then.t16, planIdentity.t16, o(shadersStatus()).translation_id);
      const placesId = first(then.places_id, planIdentity.places_id) ?? words(then.places_id, planIdentity.places_id);
      const placesLen = first(then.places_len, planIdentity.places_len);
      const checked = readiness().checked;
      const exeText = (e) => (e ? [known(e.mtime) ? `от ${fmt.date(e.mtime)}` : null,
        known(e.size) ? fmt.bytes(e.size) : null].filter(Boolean).join(", ") : null);
      const differs = (a, b) => a && b && a !== b;
      identityBox.replaceChildren(ui.kv([
        ["Видеокарта", gpuNow()],
        ["Драйвер", driver, differs(driver, oldDriver) ? `проверка была при ${oldDriver}` : null],
        ["Профиль", profileNow, differs(profileNow, profileThen) ? `проверка была для ${profileThen}` : null],
        ["Переводчик", t16 ? h("span", { class: "mono" }, t16) : null, t16 ? "отпечаток перевода" : null],
        ["Сборка рантайма", exeText(exe) || exeText(exeThen),
          exe && exeThen && (exe.mtime !== exeThen.mtime || exe.size !== exeThen.size)
            ? `проверка была при сборке ${exeText(exeThen)}` : (!exe && exeThen ? "по проверке" : null)],
        ["Статические сэмплеры", placesId !== null && placesId !== undefined
          ? `список ${placesId}${known(placesLen) ? `, ${fmt.count(placesLen, "запись", "записи", "записей")}` : ""}`
          : null],
        ["Проверено", known(checked) ? `${fmt.date(checked)} (${fmt.ago(checked)})` : null,
          p && SET_WORDS[p.set] ? `набор: ${SET_WORDS[p.set]}` : null],
      ]));
    }

    /** Whether the overview looked for a part of the cache and found none: its key is there and null (the library,
     *  the parts and the session parts are files it stats itself). Such a part is not taken from an older check. */
    function sizeGone(key) {
      const sizes = obj(ov().sizes);
      return Boolean(sizes) && key in sizes && sizes[key] === null && key !== "translations";
    }

    /** The cache's sizes: the overview's (its own look at the files and the Tools page's scan), and for a part it
     *  does not know, the last integrity check's group, named in `fromCheck`. */
    function cacheSizes() {
      const sizes = o(ov().sizes);
      const groups = o(o(check()).groups);
      const parts = o(sizes.parts);
      const fromCheck = [];
      const part = (own, key, label, ...groupIds) => {
        if (known(own) || sizeGone(key)) {
          return own;
        }
        const old = total(...groupIds.map((id) => bytesOf(groups[id])));
        if (known(old)) {
          fromCheck.push(label);
        }
        return old;
      };
      const translations = part(bytesOf(sizes.translations), "translations", "переводы", "translations");
      const library = part(bytesOf(sizes.library), "library", "библиотека", "library");
      const partBytes = part(total(bytesOf(parts.this_driver), bytesOf(parts.other_drivers), bytesOf(sizes.parts)),
        "parts", "части", "parts");
      const session = part(bytesOf(sizes.session_parts), "session_parts", "сессионные части", "session_parts");
      const lists = part(bytesOf(sizes.lists), "lists", "записи запусков", "lists", "book_shaders", "book_pipelines");
      const sum = first(sizes.total_bytes, total(translations, library, partBytes, session, lists));
      return { total: sum, translations, library, parts: partBytes, session, lists, fromCheck };
    }

    /** «переводы 858 МБ · библиотека 1,2 ГБ; кэш драйвера NVIDIA не входит»: a part taken from the integrity check
     *  says so on itself, or once at the end when every part listed is. */
    function diskHint(sizes) {
      const items = [
        ["переводы", sizes.translations], ["библиотека", sizes.library], ["части", sizes.parts],
        ["сессионные части", sizes.session], ["записи запусков", sizes.lists],
      ].filter(([, bytes]) => known(bytes));
      const old = (label) => sizes.fromCheck.includes(label);
      const allOld = items.length > 0 && items.every(([label]) => old(label));
      const list = items.map(([label, bytes]) => `${label} ${fmt.bytes(bytes)}`
        + (!allOld && old(label) ? ` (${checkWords()})` : "")).join(" · ");
      return [list ? `${list}${allOld ? ` — ${checkWords()}` : ""}` : null, "кэш драйвера NVIDIA не входит"]
        .filter(Boolean).join("; ");
    }

    /** «по проверке целостности от 01.12.2026 10:00» for what is taken from it. */
    function checkWords() {
      const at = first(o(check()).at);
      return `по проверке целостности${known(at) ? ` от ${fmt.date(at)}` : ""}`;
    }

    // ---------------------------------------------------------------- 2. По видам

    const kindTable = ui.table({
      caption: "Конвейеры по видам",
      dense: true,
      columns: [
        { key: "label", label: "Вид", render: (r) => h("span", { class: r.sub ? "sc-sub" : null }, r.label) },
        { key: "recorded", label: "Записано", align: "right", render: (r) => intOrNull(r.recorded) },
        { key: "needed", label: "Нужно профилю", align: "right", render: (r) => intOrNull(r.needed) },
        { key: "ready", label: "Готово", align: "right", render: (r) => intOrNull(r.ready) },
        { key: "todo", label: "Осталось", align: "right", render: (r) => intOrNull(r.todo) },
        { key: "not", label: "Не собираются", render: notBuilt },
        { key: "time", label: "≈ время", align: "right", nowrap: true,
          render: (r) => (known(r.seconds) ? `≈ ${fmt.duration(r.seconds)}` : null) },
      ],
      rows: [],
    });
    const kindNote = h("p", { class: "sc-note muted" });
    const stageTable = ui.table({
      caption: "Перевод шейдеров по стадиям",
      dense: true,
      columns: [
        { key: "label", label: "Стадия" },
        { key: "found", label: "Найдено в архиве игры", align: "right", render: (r) => intOrNull(r.found) },
        { key: "cached", label: "В кэше", align: "right", render: (r) => intOrNull(r.cached) },
        { key: "failed", label: "Не переводятся", align: "right", render: (r) => intOrNull(r.failed) },
      ],
      rows: [],
    });
    const stageNote = h("p", { class: "sc-note muted" });
    const unavailableBox = h("div", { class: "sc-unavailable" });
    el.append(ui.section({ title: "По видам" },
      ui.card({ title: "Конвейеры (PSO)", icon: "layers",
        subtitle: "Записано — сколько таких конвейеров игра создавала в прошлых запусках; готово — сколько из нужных "
          + "профилю рантайм загрузит по имени." }, kindNote, kindTable),
      ui.card({ title: "Перевод шейдеров", icon: "code" }, stageNote, stageTable),
      ui.card({ title: "Что заранее готовить нельзя", icon: "lock" }, unavailableBox)));

    function intOrNull(value) {
      return known(value) ? fmt.int(value) : null;
    }

    function notBuilt(r) {
      const crashed = total(r.crashed, r.hung);
      const sum = total(r.no_translation, r.refused, crashed, r.unlisted);
      if (sum === null) {
        return null;
      }
      const parts = [[r.no_translation, "не переводится"], [r.refused, "драйвер отказал"],
        [crashed, "компилятор упал или завис"], [r.unlisted, "новый статический сэмплер"]]
        .filter(([n]) => known(n) && n > 0);
      return h("span", { class: "sc-not" }, h("span", { class: "sc-not__n" }, fmt.int(sum)),
        parts.length ? h("span", { class: "sc-not__why" }, parts.map(([n, w]) => `${w} ${fmt.int(n)}`).join("; "))
          : null);
    }

    function renderKinds() {
      const p = plan();
      const byKind = o(o(p && p.estimate).by_kind);
      const kindRows = KIND_ROWS.map((row) => {
        const r = o(kindOf(row));
        return { ...r, label: row.label, sub: row.sub, seconds: first(r.seconds, r.left_s, byKind[row.id]) };
      });
      kindTable.setRows(kindRows);
      const notes = [];
      if (!p) {
        notes.push(`Чисел нет: ${whyOf("plan", TEXT.noPlan)}.`);
      } else {
        if (!obj(p.derived)) {
          notes.push("Производные конвейеры рантайм пока не записывает: строка заполнится с его обновлением.");
        }
        if (!kindRows.some((r) => known(r.seconds))) {
          notes.push(`Время по видам рантайм не считает${estimateText()
            ? ": общая оценка — в «Осталось собрать»" : ""}.`);
        }
      }
      kindNote.textContent = notes.join(" ");
      kindNote.hidden = !kindNote.textContent;

      const s = shadersStatus();
      const byStage = o(s && s.by_stage);
      stageTable.setRows(STAGE_ROWS.map((row) => {
        const r = o(byStage[row.id]);
        return { label: row.label, found: first(r.found), cached: total(r.hits, r.translated), failed: first(r.failed) };
      }));
      stageNote.textContent = !s ? `Чисел нет: ${whyOf("shaders", TEXT.noShaders)}.`
        : (!obj(s.by_stage) ? "Этот отчёт рантайма не делит шейдеры по стадиям." : "");
      stageNote.hidden = !stageNote.textContent;

      const sums = planTotals();
      const recorded = sums ? sums.recorded : null;
      const unsupported = known(p && p.unsupported_stages) ? p.unsupported_stages
        : (obj(p && p.unsupported_stages) ? total(...Object.values(p.unsupported_stages)) : null);
      let stagesReason = "переводчик эти стадии не переводит; ";
      if (known(recorded) && known(unsupported)) {
        stagesReason += unsupported === 0
          ? `в записанных запусках таких конвейеров нет (0 из ${fmt.int(recorded)}).`
          : `в записанных запусках таких конвейеров ${fmt.int(unsupported)} из ${fmt.int(recorded)}, они не собираются.`;
      } else if (known(recorded)) {
        stagesReason += `сколько их среди ${fmt.int(recorded)} записанных конвейеров, этот отчёт рантайма не говорит.`;
      } else {
        stagesReason += "сколько таких конвейеров записано, покажет проверка готовности.";
      }
      unavailableBox.replaceChildren(...UNAVAILABLE.map((item) => h("div", { class: "sc-unavailable__item" },
        h("div", { class: "sc-unavailable__title" }, item.title),
        ui.unavailable(item.reason || stagesReason))));
    }

    // ---------------------------------------------------------------- 3. Подготовка

    const modeHint = h("p", { class: "sc-note muted" });
    // The segmented control reads `disabled` of these objects when it is asked to choose (ui.segmented).
    const modeOptions = [{ value: "precompile", label: MODES.precompile.label },
      { value: "full", label: MODES.full.label }];
    const modePick = ui.segmented({
      ariaLabel: "Режим подготовки", value: choice.mode, block: true, options: modeOptions,
      onChange: (value) => {
        choice.mode = value;
        renderModeHint();
      },
    });
    const modeOff = h("div", { class: "sc-option-off", hidden: true });
    const rtToggle = ui.toggle({ checked: choice.rt, onChange: (on) => {
      choice.rt = on;
    } });
    const rtField = ui.field({ label: "Также подготовить профиль с трассировкой лучей", hint: TEXT.rtHint,
      control: rtToggle });
    const prepWhy = h("p", { class: "sc-line muted", hidden: true });
    const jobsSlider = ui.slider({
      min: JOBS_MIN, max: JOBS_MAX, step: 1, value: 4, ariaLabel: "Процессов сборки",
      format: (v) => fmt.int(v),
      onChange: async (value) => {
        choice.jobs = value;
        choice.jobsTouched = true;
        if (phase().preparing && warmActive()) {
          await post("/api/shaders/jobs", { n: value });
          await loadOverview();
        }
      },
    });
    const untilPick = ui.select({ options: UNTIL, value: choice.until, ariaLabel: "Ограничить временем",
      onChange: (value) => {
        choice.until = value;
      } });
    const prepBanners = h("div", { class: "sc-banners" });
    const shaderBar = ui.progress({ label: "Перевод шейдеров", size: "l" });
    const shaderLine = h("p", { class: "sc-line muted" });
    const pipeBar = ui.progress({ label: "Сборка конвейеров", size: "l" });
    const pipeLine = h("p", { class: "sc-line muted" });
    const procLine = h("p", { class: "sc-line" });
    const pauseBtn = ui.button({ label: "Пауза", icon: "pause", onClick: () => control("pause") });
    const resumeBtn = ui.button({ label: "Продолжить", icon: "play", onClick: () => control("resume") });
    const stopBtn = ui.button({ label: "Остановить", icon: "stop", kind: "danger", onClick: stopPrepare });
    // Why the buttons below are off: said in words, since a disabled button's title reaches neither the keyboard
    // nor a screen reader.
    const controlsWhy = h("p", { class: "sc-line muted", hidden: true });
    const progressBox = h("div", { class: "sc-progress", hidden: true },
      h("div", { class: "sc-progress__item" }, shaderBar, shaderLine),
      h("div", { class: "sc-progress__item" }, pipeBar, pipeLine),
      procLine,
      h("div", { class: "row sc-controls" }, pauseBtn, resumeBtn, stopBtn),
      controlsWhy);
    const prepCard = ui.card({ class: "sc-prepare" },
      prepWhy,
      modePick, modeOff, modeHint,
      rtField,
      ui.field({ label: "Процессов сборки", hint: TEXT.jobsHint, control: jobsSlider }),
      ui.field({ label: "Ограничить временем", hint: "Когда время выйдет, процессы дособерут текущие конвейеры и "
        + "запишут их; остальное соберёт следующая подготовка.", control: untilPick }),
      prepBanners, progressBox);
    el.append(ui.section({ title: "Подготовка" }, prepCard));

    /** The options the backend cannot run now (full, the ray-traced pass): off, with the reason in words. */
    function renderOptions() {
      const fullWhy = optionOff("full");
      modeOptions[1].disabled = Boolean(fullWhy);
      const fullItem = modePick.querySelectorAll(".seg__item")[1];
      if (fullItem) {
        if (fullWhy) {
          fullItem.setAttribute("aria-disabled", "true");
          fullItem.title = fullWhy;
        } else {
          fullItem.removeAttribute("aria-disabled");
          fullItem.removeAttribute("title");
        }
      }
      if (fullWhy && choice.mode === "full") {
        choice.mode = "precompile";
      }
      modePick.setValue(choice.mode);
      modeOff.replaceChildren(...(fullWhy ? [ui.unavailable(fullWhy, { title: `${MODES.full.label}: недоступно` })]
        : []));
      modeOff.hidden = !fullWhy;

      const rtWhy = optionOff("rt");
      if (rtWhy && choice.rt) {
        choice.rt = false;
        rtToggle.setValue(false);
      }
      rtToggle.setDisabled(Boolean(rtWhy));
      rtField.setDisabled(Boolean(rtWhy));
      rtField.setNote(rtWhy ? { text: `Недоступно: ${rtWhy}`, tone: "warn", icon: "lock" } : null);
    }

    function renderModeHint() {
      if (choice.mode !== "full") {
        modeHint.textContent = MODES.precompile.hint;
        return;
      }
      const full = o(ov().full);
      const p = plan();
      const sums = planTotals();
      const isFull = p && p.set === "full";
      const estimate = o(p && p.estimate);
      const n = first(full.pipelines, sums && sums.recorded);
      const todo = first(full.todo, isFull && sums ? sums.todo : null);
      const seconds = first(full.seconds, isFull ? estimate.seconds : null);
      const perPart = first(estimate.bytes_parts);
      const perDx = first(estimate.bytes_dxcache);
      const cacheBytes = first(full.bytes_cache, known(todo) && known(perPart) ? todo * perPart : null);
      const dxBytes = first(full.bytes_dxcache, known(todo) && known(perDx) ? todo * perDx : null);
      const drive = driveOf(o(ov().resources).dxcache_disk);
      if (known(n) && known(seconds) && known(cacheBytes) && known(dxBytes)) {
        modeHint.textContent = `Сначала проверка кэша, затем все записанные конвейеры: ${fmt.int(n)} `
          + `(≈ ${fmt.duration(seconds)}, ≈ ${fmt.bytes(cacheBytes)} на диске кэша и до ≈ ${fmt.bytes(dxBytes)} в кэше `
          + `драйвера${drive ? ` на диске ${drive}` : ""}). Можно ограничить временем.`;
      } else if (known(n)) {
        const shown = [
          known(seconds) ? `≈ ${fmt.duration(seconds)}` : null,
          known(cacheBytes) ? `≈ ${fmt.bytes(cacheBytes)} на диске кэша` : null,
          known(dxBytes) ? `до ≈ ${fmt.bytes(dxBytes)} в кэше драйвера${drive ? ` на диске ${drive}` : ""}` : null,
        ].filter(Boolean);
        modeHint.textContent = `Сначала проверка кэша, затем все записанные конвейеры: ${fmt.int(n)}`
          + `${shown.length ? ` (${shown.join(", ")})` : ""}. ${fullEstimateWhy(p, known(seconds),
            known(cacheBytes), known(dxBytes))}Можно ограничить временем.`;
      } else {
        modeHint.textContent = "Сначала проверка кэша, затем все записанные конвейеры. Сколько их и сколько это займёт, "
          + "покажет проверка готовности. Можно ограничить временем.";
      }
    }

    /** Why the full preparation's time or space is not given, by its actual cause: the backend's own words
     *  (why_of.full), no build on this driver yet, a readiness check that counted another set, or a plan without
     *  the sizes. */
    function fullEstimateWhy(p, haveTime, haveCache, haveDriver) {
      // Only what is really missing is named, so the sentence never contradicts a size printed just before it.
      const missing = [];
      if (!haveTime) missing.push("времени");
      if (!haveCache && !haveDriver) missing.push("места на диске");
      else if (!haveCache) missing.push("места на диске кэша");
      else if (!haveDriver) missing.push("места в кэше драйвера");
      if (!missing.length) {
        return "";
      }
      const what = missing.join(" и ");
      const own = data.ovError ? null : words(o(ov().why_of).full);
      if (own) {
        return `Оценки ${what} для полной подготовки нет: ${own.replace(/[.\s]+$/, "")}.`;
      }
      const estimate = obj(p && p.estimate);
      if (!estimate || estimate.basis === "none" || !estimate.basis || !known(first(estimate.seconds))) {
        return `Сколько это займёт ${what}, станет ясно после первой сборки на этом драйвере.`;
      }
      if (p.set !== "full") {
        return `Оценку ${what} для полной подготовки рантайм пока не даёт: последняя проверка готовности считала `
          + (SET_WORDS[p.set] ? `набор «${SET_WORDS[p.set]}».` : "другой набор.");
      }
      return `Оценку ${what} рантайм пока не даёт: в проверке готовности её нет.`;
    }

    function warmDone(w) {
      const done = o(w.done);
      return total(done.made, done.refused, done.crashed, done.hung);
    }

    function warmTotal(w) {
      return first(w.total, w.todo, o(w.plan).todo, o(w.plan).total);
    }

    function share(done, all) {
      return known(done) && known(all) && all > 0 ? done / all : null;
    }

    function renderPrepare() {
      const now = phase();
      const s = shadersStatus();
      const w = warm();
      const sActive = translating();
      const wActive = warmActive();
      const active = now.preparing || sActive || wActive;
      progressBox.hidden = !active;

      // Translation.
      if (s && (sActive || active)) {
        const done = first(s.looked);
        const all = first(s.total);
        const part = share(done, all);
        shaderBar.set({
          label: "Перевод шейдеров",
          value: s.state === "done" ? 1 : part,
          text: known(done) && known(all) ? `${fmt.int(done)} из ${fmt.int(all)} (${fmt.share(part)})`
            : (s.state === "done" ? "готово" : ""),
          tone: s.state === "failed" ? "bad" : (s.state === "done" ? "ok" : null),
        });
        shaderLine.textContent = sActive ? [
          known(s.rate_per_s) ? `${fmt.num(s.rate_per_s, s.rate_per_s < 10 ? 1 : 0)} шейд./с` : null,
          known(s.left_s) ? `осталось ≈ ${fmt.duration(s.left_s)}` : null,
        ].filter(Boolean).join(" · ") : "";
      } else {
        shaderBar.set({ label: "Перевод шейдеров", value: null, text: active ? "ждёт отчёта рантайма" : "", tone: null });
        shaderLine.textContent = active ? `Отчёта о переводе нет: ${whyOf("shaders", TEXT.noShaders)}.` : "";
      }
      shaderLine.hidden = !shaderLine.textContent;

      // Pipelines.
      const ww = o(w);
      const done = warmDone(ww);
      const all = warmTotal(ww);
      const part = share(done, all);
      if (w && (wActive || active)) {
        pipeBar.set({
          label: "Сборка конвейеров",
          value: part,
          text: known(done) && known(all) ? `${fmt.int(done)} из ${fmt.int(all)} (${fmt.share(part)})`
            : (ww.state === "planning" ? "расчёт плана" : ""),
          tone: ww.state === "paused" || ww.state === "pausing" ? "warn" : null,
        });
        const basis = BASIS_WORDS[ww.left_basis];
        pipeLine.textContent = wActive ? [
          known(ww.rate_30s) ? `${fmt.num(ww.rate_30s, ww.rate_30s < 10 ? 1 : 0)} конв./с за 30 с` : null,
          known(ww.rate_session) ? `в среднем ${fmt.num(ww.rate_session, ww.rate_session < 10 ? 1 : 0)}` : null,
          known(ww.left_s) && ww.left_basis !== "none"
            ? `осталось ≈ ${fmt.duration(ww.left_s)}${basis ? ` (${basis})` : ""}` : TEXT.noEta,
        ].filter(Boolean).join(" · ") : "";
      } else {
        pipeBar.set({ label: "Сборка конвейеров", value: null, text: active ? "ещё не началась" : "", tone: null });
        pipeLine.textContent = "";
      }
      pipeLine.hidden = !pipeLine.textContent;

      // Processes and the governor.
      const proc = o(ww.processes);
      const running = first(proc.running);
      const most = first(proc.asked, choice.jobsTouched ? choice.jobs : null);
      const allowed = first(proc.allowed, o(data.governor).jobs_allowed);
      let fewer = null;
      if (known(allowed) && known(most) && allowed < most) {
        if (proc.limited_by === "commit") {
          fewer = `мало памяти для выделения${known(ww.commit_left_mb) ? ` (свободно ${fmt.gb(ww.commit_left_mb, 1)})`
            : ""}`;
        } else {
          fewer = words(o(data.governor).why, o(ov().governor).why) || (proc.limited_by === "control"
            ? "так задал лаунчер" : null);
        }
      }
      procLine.textContent = wActive && known(running)
        ? `Процессов: ${fmt.int(running)}${known(most) ? ` из ${fmt.int(most)}` : ""}${fewer ? ` — меньше: ${fewer}` : ""}`
        : "";
      procLine.hidden = !procLine.textContent;

      // The buttons.
      const paused = ww.state === "paused" || ww.state === "pausing";
      const canControl = now.preparing;
      const controlWhy = canControl ? null : "Подготовка запущена не из этого лаунчера: управлять ей отсюда нельзя.";
      // A play start can skip only its pipeline stage (the warm drains, the script goes on to the game).
      const stopWhy = controlWhy || (now.kind === "play" && now.stage !== "pipelines"
        ? "Перевод шейдеров пропустить нельзя: кнопка заработает на сборке конвейеров." : null);
      const cancelling = ww.state === "cancelling" && wActive;
      const cancellingWhy = cancelling ? "Подготовка останавливается: процессы дособирают текущие конвейеры и "
        + "записывают свои части." : null;
      // The pause is a drain of the pipeline build; the translation has none (it is stopped instead).
      const pauseWhy = controlWhy || cancellingWhy || (wActive ? null
        : (sActive ? TEXT.translating : "Пауза ставится во время сборки конвейеров."));
      pauseBtn.hidden = paused;
      resumeBtn.hidden = !paused;
      pauseBtn.setDisabled(Boolean(pauseWhy));
      pauseBtn.title = pauseWhy || "";
      resumeBtn.setDisabled(Boolean(controlWhy));
      resumeBtn.title = controlWhy || "";
      stopBtn.setDisabled(Boolean(stopWhy || cancellingWhy));
      stopBtn.title = stopWhy || cancellingWhy || "";
      stopBtn.setLabel(now.kind === "play" ? "Пропустить остаток" : "Остановить");
      // In words under the buttons: the reasons not said by a banner already (the translation's is, below).
      const said = [];
      if (controlWhy || cancellingWhy) {
        said.push(controlWhy || cancellingWhy);
      } else {
        if (stopWhy) {
          said.push(stopWhy);
        }
        if (!paused && pauseWhy && pauseWhy !== TEXT.translating) {
          said.push(pauseWhy);
        }
      }
      controlsWhy.textContent = active ? said.join(" ") : "";
      controlsWhy.hidden = !controlsWhy.textContent;

      // The notes: what the start could not carry, pause, translation, the end, an interrupted session.
      prepBanners.replaceChildren();
      if (startNotes && !active && unixNow() - startNotes.at > 30) {
        startNotes = null;
      }
      if (startNotes) {
        prepBanners.append(ui.banner({ kind: "warn", title: "Подготовка идёт не так, как выбрано",
          text: startNotes.notes.join(" ") }));
      }
      if (active && paused) {
        prepBanners.append(ui.banner({ kind: "info", title: "Пауза", text: TEXT.pause }));
      } else if (active && sActive && !wActive) {
        prepBanners.append(ui.banner({ kind: "info", text: TEXT.translating }));
      }
      if (!active) {
        const ended = endedNote(ww);
        if (ended) {
          prepBanners.append(ended);
        }
      }
      if (warmProblem(ww)) {
        prepBanners.append(warmProblem(ww));
      }

      const why = blocked("prepare");
      prepareBtn.setDisabled(Boolean(why));
      prepareBtn.title = why || "";
      // The header's button is far from here: why it is off is said at the top of this card too (while this
      // launcher prepares, the progress below says so itself).
      prepWhy.textContent = why && !now.preparing ? why : "";
      prepWhy.hidden = !prepWhy.textContent;
      if (!choice.jobsTouched) {
        jobsSlider.setValue(Math.max(JOBS_MIN, Math.min(JOBS_MAX, Math.round(defaultJobs()))));
      }
      renderOptions();
      renderModeHint();
    }

    /** The end of the last preparation (done, out of time) or an offer to continue an interrupted one. */
    function endedNote(ww) {
      // A warm begun after the session ended is a newer preparation's (the script's, another launcher's): the
      // banner speaks of it alone, as with no session.
      const last = obj(ov().session);
      const newer = Boolean(last) && known(last.ended) && known(ww.started_unix) && ww.started_unix > last.ended + 5;
      const session = newer ? null : last;
      const done = o(ww.done);
      const crashed = total(done.crashed, done.hung);
      // warm.json is the last warm's, which may be an older preparation's: a preparation stopped while it translated
      // leaves the one before it there. Whose it is: true, false, or null when nothing tells.
      const warmOfSession = sessionOwns(ww, session);
      if ((ww.state === "done" || ww.state === "done-budget") && warmOfSession !== false) {
        const parts = [
          `собрано ${fmt.int(first(done.made))}`,
          `не собираются ${fmt.int(first(done.refused))}`,
          `компилятор упал или завис на ${fmt.int(crashed)} (повторятся один раз после смены драйвера или переводчика)`,
        ];
        if (known(ww.elapsed_s)) {
          parts.push(fmt.duration(ww.elapsed_s));
        }
        const head = ww.state === "done-budget" ? "Отведённое время вышло: " : "Готово: ";
        const tail = ww.state === "done-budget" ? " Остальное соберёт следующая подготовка." : "";
        return ui.banner({ kind: ww.state === "done" ? "ok" : "info", text: `${head}${parts.join(", ")}.${tail}` });
      }
      // The last preparation finished, but warm.json does not say so as its own: its end from the session alone.
      if (session && (session.ended_how === "done" || session.ended_how === "done-budget")) {
        return sessionDoneNote(session, warmOfSession);
      }
      const interrupted = session && session.ended_how !== "done" && session.ended_how !== "done-budget"
        && (session.ended_how || !known(session.ended))
        ? session : null;
      // A warm of an older preparation says nothing of the last one: it is not taken as interrupted.
      // The backend's word on the warm's process comes first (as warmActive() takes it): a warm that died a moment ago
      // still has a fresh warm.json, and the page's own 10 s freshness test alone would not see it gone.
      const gone = o(ov().warm_summary).gone === true || (WARM_ACTIVE.includes(ww.state) && !warmActive());
      const cancelled = warmOfSession !== false && (ww.state === "cancelled" || gone);
      if (!interrupted && !cancelled) {
        return null;
      }
      const s = o(interrupted);
      // The warm's counts are this banner's only when the warm is what it speaks of: no session, or the session's own.
      const useWarm = !interrupted || warmOfSession === true;
      const when = first(s.ended, useWarm ? ww.updated_unix : null, s.updated, s.started);
      const sDone = first(s.done, o(s.done).pipelines, useWarm ? warmDone(ww) : null);
      const sTotal = first(s.totals, o(s.totals).pipelines, o(s.totals).total, useWarm ? warmTotal(ww) : null);
      const mode = MODES[s.mode] ? s.mode : (useWarm && ww.set === "full" ? "full" : "precompile");
      const at = known(when) ? ` ${fmt.date(when)}` : "";
      let text;
      if (known(sDone) && known(sTotal)) {
        text = `Подготовка прервана${at}: ${fmt.int(sDone)} из ${fmt.int(sTotal)}. Продолжить — собранное не повторится.`;
      } else if (interrupted && warmOfSession !== true && stoppedInTranslation(s)) {
        text = `Подготовка прервана${at} во время перевода шейдеров: сборка конвейеров не начиналась. Продолжить — `
          + "переведённое не повторится.";
      } else {
        text = `Подготовка прервана${at}: сколько собрано, рантайм не записал. Продолжить — собранное не повторится.`;
      }
      const why = blocked("prepare");
      return ui.banner({
        kind: "warn", text,
        actions: ui.button({ label: "Продолжить", icon: "play", size: "s", kind: "secondary", disabled: Boolean(why),
          title: why || undefined, onClick: () => startPrepare(mode, true) }),
      });
    }

    /** The end of a finished session whose warm.json is not its own (or not known to be): the counts the backend
     *  copied into the session while the warm was its own (session.done), never the other warm's. */
    function sessionDoneNote(s, warmOfSession) {
      const d = o(s.done);
      const budget = s.ended_how === "done-budget";
      const when = first(s.ended, s.updated);
      const at = known(when) ? ` ${fmt.date(when)}` : "";
      const tail = budget ? " Остальное соберёт следующая подготовка." : "";
      const made = first(d.made);
      const refused = first(d.refused);
      let text;
      if (known(made) || known(refused)) {
        const parts = [
          `собрано ${fmt.int(made)}`,
          `не собираются ${fmt.int(refused)}`,
          `компилятор упал или завис на ${fmt.int(total(d.crashed, d.hung))} (повторятся один раз после смены `
            + "драйвера или переводчика)",
        ];
        if (known(s.started) && known(s.ended) && s.ended >= s.started) {
          parts.push(fmt.duration(s.ended - s.started));
        }
        text = `${budget ? "Отведённое время вышло" : "Готово"}${at}: ${parts.join(", ")}.${tail}`;
      } else {
        const whose = warmOfSession === false ? " — отчёт о сборке на диске остался от прежней подготовки"
          : (warmOfSession === null ? " — по отчёту о сборке на диске не понять, к какой подготовке он относится" : "");
        text = `${budget ? "Отведённое время вышло" : "Подготовка закончена"}${at}: сколько конвейеров собрано, `
          + `рантайм не записал${whose}.${tail}`;
      }
      return ui.banner({ kind: budget ? "info" : "ok", text });
    }

    /** Whether warm.json belongs to the session (begun at most 5 s before it, as the backend's _close_session
     *  counts); null when there is no session or nothing in either tells. */
    function sessionOwns(ww, session) {
      if (!session || !known(session.started)) {
        return null;
      }
      if (known(ww.started_unix)) {
        return ww.started_unix >= session.started - 5;
      }
      if (known(ww.updated_unix)) {
        return ww.updated_unix >= session.started;
      }
      return null;
    }

    /** Whether the session was stopped in its translation: shaders.json is the session's and did not finish. */
    function stoppedInTranslation(session) {
      const s = o(shadersStatus());
      const started = first(s.started_unix, s.updated_unix);
      return known(session.started) && known(started) && started >= session.started - 5 && s.state !== "done";
    }

    function warmProblem(ww) {
      if (ww.state !== "failed" && ww.state !== "refused") {
        return null;
      }
      const head = ww.state === "refused" ? "Рантайм не начал сборку" : "Сборка конвейеров не удалась";
      return ui.banner({ kind: ww.state === "refused" ? "warn" : "bad", title: head,
        text: words(ww.why) ? `Причина, как её назвал рантайм: ${ww.why}` : "Рантайм не назвал причину." });
    }

    // ---------------------------------------------------------------- 4. Ресурсы ПК

    const commitStat = ui.stat({ label: "Свободно для выделения (commit)", unit: "ГБ" });
    const ramStat = ui.stat({ label: "ОЗУ свободно", unit: "ГБ" });
    const vramStat = ui.stat({ label: "Видеопамять", unit: "ГБ" });
    const gpuTempStat = ui.stat({ label: "Температура GPU", unit: "°C" });
    const cpuStat = ui.stat({ label: "Загрузка CPU", unit: "%" });
    const cacheDiskStat = ui.stat({ label: "Свободно на диске кэша", unit: "ГБ" });
    const dxDiskStat = ui.stat({ label: "Свободно на диске кэша драйвера", unit: "ГБ" });
    const governorLine = h("p", { class: "sc-line", hidden: true });
    el.append(ui.section({ title: "Ресурсы ПК" }, ui.card({ title: "Что смотрит подготовка", icon: "gauge" },
      statGrid("12rem", commitStat, ramStat, vramStat, gpuTempStat, cpuStat, cacheDiskStat,
        dxDiskStat),
      governorLine,
      h("p", { class: "sc-note muted" }, TEXT.rules),
      ui.unavailable(TEXT.cpuTemp, { title: "Температура процессора: недоступно", icon: "thermometer" }))));

    const gbNumber = (mb) => fmt.num(mb / 1024, 1);

    function renderResources() {
      const sample = data.sample !== undefined ? data.sample : (obj(o(ov().resources).sample)
        || obj(o(stateNow().hardware).latest));
      const s = o(sample);
      const why = o(s.why);
      const absent = sample ? "нет данных" : TEXT.noSample;
      const commitFree = known(s.commit_limit_mb) && known(s.commit_used_mb) ? s.commit_limit_mb - s.commit_used_mb
        : null;
      commitStat.set({
        value: known(commitFree) ? gbNumber(commitFree) : null, why: why.ram || absent,
        hint: known(s.commit_limit_mb) ? `из ${fmt.gb(s.commit_limit_mb)}` : "",
        tone: known(commitFree) ? (commitFree < 2048 ? "bad" : (commitFree < 4096 ? "warn" : null)) : null,
      });
      const ramFree = known(s.ram_total_mb) && known(s.ram_used_mb) ? s.ram_total_mb - s.ram_used_mb : null;
      ramStat.set({
        value: known(ramFree) ? gbNumber(ramFree) : null, why: why.ram || absent,
        hint: known(s.ram_total_mb) ? `из ${fmt.gb(s.ram_total_mb)}` : "",
        tone: known(ramFree) && ramFree < 1536 ? "warn" : null,
      });
      vramStat.set({
        value: known(s.vram_used_mb) ? gbNumber(s.vram_used_mb) : null, why: why.vram_used_mb || absent,
        hint: known(s.vram_total_mb) ? `занято из ${fmt.gb(s.vram_total_mb, 1)}` : "занято",
      });
      gpuTempStat.set({
        value: known(s.gpu_temp_c) ? fmt.num(s.gpu_temp_c, 0) : null, why: why.gpu_temp_c || absent,
        hint: "пауза с 87 °C до 80 °C — порог лаунчера",
        tone: known(s.gpu_temp_c) ? (s.gpu_temp_c >= 87 ? "bad" : (s.gpu_temp_c >= 80 ? "warn" : null)) : null,
      });
      cpuStat.set({
        value: known(s.cpu_percent) ? fmt.num(s.cpu_percent, 0) : null, why: why.cpu_percent || absent,
        hint: known(s.cpu_busiest) ? `самое загруженное ядро ${fmt.num(s.cpu_busiest, 0)} %` : "",
      });
      const resources = o(ov().resources);
      const disk = o(o(warm()).disk);
      const cacheDisk = o(resources.cache_disk);
      const dxDisk = o(resources.dxcache_disk);
      const cacheFree = first(cacheDisk.free_mb, disk.cache_free_mb);
      const dxFree = first(dxDisk.free_mb, disk.dxcache_free_mb);
      const diskWhy = whyOf("resources", "лаунчер не прислал сведений о дисках");
      cacheDiskStat.set({
        value: known(cacheFree) ? gbNumber(cacheFree) : null, why: diskWhy,
        hint: [driveOf(cacheDisk) ? `диск ${driveOf(cacheDisk)}` : null,
          known(cacheDisk.total_mb) ? `из ${fmt.gb(cacheDisk.total_mb)}` : null].filter(Boolean).join(", "),
        tone: known(cacheFree) ? (cacheFree < 3072 ? "bad" : (cacheFree < 10240 ? "warn" : null)) : null,
      });
      dxDiskStat.set({
        value: known(dxFree) ? gbNumber(dxFree) : null, why: diskWhy,
        hint: [driveOf(dxDisk) ? `диск ${driveOf(dxDisk)}` : null,
          known(dxDisk.total_mb) ? `из ${fmt.gb(dxDisk.total_mb)}` : null].filter(Boolean).join(", "),
        tone: known(dxFree) ? (dxFree < 5120 ? "bad" : (dxFree < 10240 ? "warn" : null)) : null,
      });
      const governor = obj(data.governor) || obj(ov().governor);
      const say = governor && words(governor.why);
      governorLine.textContent = say ? `Лаунчер: ${say}` : "";
      governorLine.hidden = !say;
    }

    // ---------------------------------------------------------------- 5. Кэш

    const cacheBox = h("div", { class: "sc-cache" });
    const checkResult = h("div", { class: "sc-check" });
    const cacheJob = jobBar();
    const deepToggle = ui.toggle({ label: "Глубокая проверка: загрузить каждый готовый конвейер в отдельном процессе" });
    const checkBtn = ui.button({
      label: "Проверить целостность", icon: "shield-check",
      onClick: () => runJob("/api/shaders/check", { deep: deepToggle.getValue() }, "Проверка целостности", cacheJob),
    });
    const repairBtn = ui.button({ label: "Восстановить повреждённое", icon: "refresh", onClick: repairCache });
    const updateBtn = ui.button({ label: "Обновить устаревшее", icon: "download", onClick: updateCache });
    const pruneBtn = ui.button({ label: "Освободить место", icon: "archive", kind: "danger", onClick: pruneCache });
    const updateHint = h("p", { class: "field__hint" });
    el.append(ui.section({ title: "Кэш" }, ui.card({ title: "Файлы кэша", icon: "hard-drive" },
      cacheBox,
      h("div", { class: "sc-actions" },
        h("div", { class: "sc-action" }, checkBtn, h("p", { class: "field__hint" }, TEXT.checkHint), deepToggle),
        h("div", { class: "sc-action" }, repairBtn,
          h("p", { class: "field__hint" }, "Повреждённое переедет в cache-quarantine, недостающее будет переведено и "
            + "собрано заново. Ничего не удаляется.")),
        h("div", { class: "sc-action" }, updateBtn, updateHint),
        h("div", { class: "sc-action" }, pruneBtn,
          h("p", { class: "field__hint" }, "Части и библиотеки прежних драйверов и переводы старых версий переводчика "
            + "уйдут в карантин."))),
      cacheJob, checkResult,
      h("p", { class: "sc-note muted" }, TEXT.limit))));

    function checkSums() {
      const c = check();
      if (!c) {
        return null;
      }
      const groups = Object.values(o(c.groups)).filter(obj);
      const sum = (key) => total(...groups.map((g) => g[key]));
      return { files: sum("files"), damaged: sum("damaged"), outdated: sum("outdated"),
        damagedBytes: first(c.damaged_bytes), outdatedBytes: first(c.outdated_bytes) };
    }

    async function repairCache() {
      const sums = checkSums();
      const what = sums && known(sums.damaged)
        ? `(${[fmt.count(sums.damaged, "файл", "файла", "файлов"), known(sums.damagedBytes)
          ? fmt.bytes(sums.damagedBytes) : null].filter(Boolean).join(", ")})`
        : "(сколько их, покажет проверка: её ещё не было)";
      const yes = await ctx.confirm({
        title: "Восстановить повреждённое?",
        text: `Повреждённые файлы ${what} переедут в cache-quarantine, затем недостающее будет переведено и собрано `
          + "заново. Ничего не удаляется.",
        confirmLabel: "Восстановить",
      });
      if (yes) {
        await runJob("/api/shaders/repair", { confirm: true }, "Восстановление кэша", cacheJob);
      }
    }

    async function pruneCache() {
      const sums = checkSums();
      const size = sums && known(sums.outdatedBytes) ? ` (${fmt.bytes(sums.outdatedBytes)})` : "";
      const yes = await ctx.confirm({
        title: "Освободить место?",
        text: `В карантин уйдёт устаревшее: части и библиотеки прежних драйверов, переводы старых версий переводчика${size}.`,
        confirmLabel: "Перенести в карантин",
        danger: true,
      });
      if (yes) {
        await runJob("/api/shaders/prune", { confirm: true }, "Освобождение места", cacheJob);
      }
    }

    async function updateCache() {
      choice.mode = "precompile";
      modePick.setValue("precompile");
      renderModeHint();
      await startPrepare("precompile", false);
    }

    function updateText() {
      const stale = staleList();
      const todo = stale.length ? null : readiness().todo;
      const groups = o(o(check()).groups);
      const translations = first(o(groups.translations).outdated);
      if (known(todo) || known(translations)) {
        return "Пересоберёт то, что не подходит текущему драйверу, переводчику и рантайму: "
          + `${known(todo) ? fmt.count(todo, "конвейер", "конвейера", "конвейеров")
            : `конвейеры (${stale.length ? "сколько, покажет новая проверка готовности" : DASH})`}, `
          + `${known(translations) ? fmt.count(translations, "шейдер", "шейдера", "шейдеров")
            : `шейдеры (${DASH})`}.`;
      }
      return "Пересоберёт то, что не подходит текущему драйверу, переводчику и рантайму; сколько этого, покажут "
        + "проверка готовности и проверка целостности.";
    }

    function renderCache() {
      const sizes = o(ov().sizes);
      const groups = o(o(check()).groups);
      const library = obj(ov().library);
      const p = plan();
      const held = o(p && p.held);
      const parts = o(sizes.parts);
      const fileWords = (n) => fmt.count(n, "файл", "файла", "файлов");
      const plainSize = (value) => {
        const b = bytesOf(value);
        const n = first(o(value).files);
        const text = [known(n) ? fileWords(n) : null, known(b) ? fmt.bytes(b) : null].filter(Boolean).join(", ");
        return text || null;
      };
      // The overview's size of a part; else (a part it does not report as missing) the last check's, said as such.
      const sizeText = (key, fallback) => {
        const own = plainSize(sizes[key]);
        if (own || sizeGone(key)) {
          return own;
        }
        const old = plainSize(fallback);
        return old ? `${old} (${checkWords()})` : null;
      };

      // The library: whether it fits this driver. The file's own size (the overview stats it) comes first; without
      // the file there is no library now, whatever an older check or its envelope said.
      const driver = driverNow();
      const libDriver = driverName(library && library.driver);
      const libSize = sizeGone("library") ? null
        : (sizeText("library", null) || plainSize(library && known(library.bytes) ? { bytes: library.bytes } : null)
          || sizeText("library", groups.library));
      let libHint = null;
      if (!libSize) {
        libHint = whyOf("library", TEXT.noLibrary);
      } else if (libDriver && driver) {
        libHint = libDriver === driver ? `подходит драйверу ${driver}` : `собрана для драйвера ${libDriver}: этому не подходит`;
      } else if (libDriver) {
        libHint = `собрана для драйвера ${libDriver}`;
      } else {
        libHint = whyOf("library", "для какого драйвера она собрана, рантайм не записал");
      }

      // The parts of the preparation, by driver: the overview's look at the folder; without it, the counts the last
      // readiness check held (plan.held), said as such; none when the overview found no parts now.
      const partsGone = sizeGone("parts");
      const ownThis = first(o(parts.this_driver).files);
      const ownOther = first(o(parts.other_drivers).files);
      const fromHeld = !partsGone && !known(ownThis) && !known(ownOther)
        && (known(held.parts) || known(held.parts_other_drivers));
      const thisParts = fromHeld ? first(held.parts) : ownThis;
      const otherParts = fromHeld ? first(held.parts_other_drivers) : ownOther;
      const partsText = known(thisParts) || known(otherParts)
        ? `этого драйвера: ${fmt.int(thisParts)}; других: ${fmt.int(otherParts)}` : null;
      const ownPartsBytes = total(bytesOf(parts.this_driver), bytesOf(parts.other_drivers), bytesOf(sizes.parts));
      const oldPartsBytes = known(ownPartsBytes) || partsGone ? null : bytesOf(groups.parts);
      const partsBytes = known(ownPartsBytes) ? fmt.bytes(ownPartsBytes)
        : (known(oldPartsBytes) ? `${fmt.bytes(oldPartsBytes)} (${checkWords()})` : null);
      const heldAt = first(o(p).at);
      const partsHint = partsText
        ? [partsBytes, fromHeld ? `по проверке готовности${known(heldAt) ? ` от ${fmt.date(heldAt)}` : ""}` : null]
          .filter(Boolean).join("; ") || null
        : (partsGone ? whyOf("parts", "частей подготовки сейчас нет") : (partsBytes || whyOf("parts", TEXT.noPlan)));

      // The lists of past runs: created (booked) and drawn.
      const lists = o(sizes.lists);
      const sums = planTotals();
      const created = first(lists.created, sums && sums.recorded);
      const drawn = first(lists.drawn);
      const listText = known(created) || known(drawn)
        ? `игра создавала ${fmt.int(created)}, рисовала ${fmt.int(drawn)}` : null;

      // The translations' and the driver cache's sizes come from the Tools page's cache scan.
      const scanned = first(sizes.scanned_unix);
      const scanWords = known(scanned) ? `по проверке кэша от ${fmt.date(scanned)}` : null;
      const translationsText = sizeText("translations", groups.translations);
      const sessionText = sizeText("session_parts", groups.session_parts);
      const dxText = plainSize(sizes.dxcache);
      const dxWhy = plainSize(sizes.translations)
        ? "проверка кэша на странице «Инструменты» не сообщила размер кэша драйвера"
        : whyOf("sizes", TEXT.noSizes);

      cacheBox.replaceChildren(ui.kv([
        ["Переведённые шейдеры", translationsText,
          translationsText ? (plainSize(sizes.translations) ? scanWords : null) : whyOf("sizes", TEXT.noSizes)],
        ["Библиотека конвейеров", libSize, libHint],
        ["Части подготовки", partsText, partsHint],
        ["Сессионные части игры", sessionText, sessionText ? null
          : whyOf("session_parts", "рантайм пока не сохраняет конвейеры, собранные в игре, отдельными частями")],
        ["Списки прошлых запусков", listText, listText ? null : TEXT.noPlan],
        ["Кэш драйвера NVIDIA", dxText,
          dxText ? [scanWords, TEXT.dxcacheOnly].filter(Boolean).join("; ") : `${dxWhy}; ${TEXT.dxcacheOnly}`],
      ]));

      // The last integrity check.
      const c = check();
      checkResult.replaceChildren();
      if (!c) {
        checkResult.append(h("p", { class: "muted" }, `Результата нет: ${whyOf("check", TEXT.noCheck)}.`));
      } else {
        const sumsCheck = checkSums();
        checkResult.append(h("p", { class: "sc-check__head" },
          `Проверено ${fmt.int(sumsCheck.files)} ${fmt.plural(sumsCheck.files, "файл", "файла", "файлов")}: `
            + `повреждено ${fmt.int(sumsCheck.damaged)}, устарело ${fmt.int(sumsCheck.outdated)}.`,
          known(c.at) ? h("span", { class: "muted" }, ` ${fmt.date(c.at)}`) : null));
        const deep = obj(c.deep);
        if (deep) {
          checkResult.append(h("p", { class: "muted" }, `Глубокая проверка: загружено ${fmt.int(first(deep.loaded))}, `
            + `не загрузилось ${fmt.int(first(deep.failed))}, сбросили видеокарту `
            + `${fmt.int(known(deep.files_that_removed_the_device) ? deep.files_that_removed_the_device
              : (Array.isArray(deep.files_that_removed_the_device) ? deep.files_that_removed_the_device.length : null))}.`));
        }
        const rows = CHECK_GROUPS.map((g) => ({ ...o(groups[g.id]), label: g.label, id: g.id }))
          .filter((r) => r.id in groups);
        if (rows.length) {
          checkResult.append(ui.table({
            caption: "Проверка целостности по видам файлов", dense: true, rows,
            columns: [
              { key: "label", label: "Файлы" },
              { key: "files", label: "Всего", align: "right", render: (r) => intOrNull(r.files) },
              { key: "bytes", label: "Размер", align: "right", render: (r) => (known(r.bytes) ? fmt.bytes(r.bytes) : null) },
              { key: "damaged", label: "Повреждено", align: "right", render: (r) => intOrNull(r.damaged) },
              { key: "outdated", label: "Устарело", align: "right", render: (r) => intOrNull(r.outdated) },
              { key: "reasons", label: "Причины", render: reasonsText },
            ],
          }));
        }
      }

      updateHint.textContent = updateText();
      const changeWhy = blocked("change");
      for (const btn of [repairBtn, pruneBtn, updateBtn]) {
        btn.setDisabled(Boolean(changeWhy));
        btn.title = changeWhy || "";
      }
      const checkWhy = blocked("check");
      checkBtn.setDisabled(Boolean(checkWhy));
      checkBtn.title = checkWhy || "";
    }

    function reasonsText(r) {
      const reasons = Object.entries(o(r.reasons)).filter(([, n]) => known(n) && n > 0);
      const torn = known(r.torn_bytes) && r.torn_bytes > 0 ? `оборвано ${fmt.bytes(r.torn_bytes)}` : null;
      const list = reasons.map(([key, n]) => `${CHECK_REASONS[key] || key}: ${fmt.int(n)}`);
      if (torn) {
        list.push(torn);
      }
      return list.length ? list.join("; ") : null;
    }

    // ---------------------------------------------------------------- 6. В игре (последний запуск)

    const compiledStat = ui.stat({ label: "Собрано в игре" });
    const slowStat = ui.stat({ label: "из них ≥ 1 с" });
    const takenStat = ui.stat({ label: "Взято без компиляции" });
    const hitStat = ui.stat({ label: "Попадание в кэш", unit: "%" });
    const waitStat = ui.stat({ label: "Ожидание конвейеров" });
    const droppedStat = ui.stat({ label: "Рисунков пропущено: конвейер не готов" });
    const worldStat = ui.stat({ label: "Время до мира" });
    const lastHead = h("p", { class: "sc-line muted" });
    const runsTable = ui.table({
      caption: "Запуски до и после подготовки",
      dense: true,
      empty: "Запусков игры из этого лаунчера ещё не было.",
      columns: [
        { key: "when", label: "Запуск", render: (r) => h("span", { class: "sc-run" }, h("span", {}, fmt.date(r.when)),
          r.profile ? h("span", { class: "muted" }, r.profile) : null) },
        { key: "mode", label: "Режим", render: (r) => r.mode },
        { key: "ready", label: "Готово на старте", align: "right", render: (r) => r.ready },
        { key: "fps", label: "FPS ср.", align: "right", render: (r) => (known(r.fps) ? fmt.fps(r.fps) : null) },
        { key: "low1", label: "1 % low", align: "right", render: (r) => (known(r.low1) ? fmt.fps(r.low1) : null) },
        { key: "low01", label: "0,1 % low", align: "right",
          render: (r) => (known(r.low01) ? fmt.fps(r.low01) : null) },
        { key: "frame", label: "Кадр, медиана", align: "right", nowrap: true,
          render: (r) => (known(r.frame) ? fmt.ms(r.frame) : null) },
        { key: "freezes", label: "Фризы ≥ 250 мс", align: "right", render: (r) => intOrNull(r.freezes) },
        { key: "compiled", label: "Собрано в игре", align: "right", render: (r) => r.compiledText },
        { key: "hit", label: "Попадание в кэш", align: "right",
          render: (r) => (known(r.hit) ? `${fmt.share(r.hit)}${known(r.compiled) ? "" : "*"}` : null) },
        { key: "dropped", label: "Пропущено рисунков", align: "right", render: (r) => intOrNull(r.dropped) },
        { key: "commit", label: "Мин. свободно commit", align: "right", nowrap: true,
          render: (r) => (known(r.commit) ? fmt.gb(r.commit, 1) : null) },
        { key: "vram", label: "Видеопамять, макс.", align: "right", nowrap: true,
          render: (r) => (known(r.vram) ? fmt.gb(r.vram, 1) : null) },
        { key: "world", label: "До мира", align: "right", nowrap: true,
          render: (r) => (known(r.world) ? fmt.durationMs(r.world) : null) },
      ],
      rows: [],
    });
    const runsFoot = h("p", { class: "sc-note muted", hidden: true });
    el.append(ui.section({ title: "В игре (последний запуск)" },
      ui.card({ title: "Последний запуск", icon: "activity" }, lastHead,
        statGrid("12rem", compiledStat, slowStat, takenStat, hitStat, waitStat, droppedStat,
          worldStat),
        h("p", { class: "sc-note muted" }, TEXT.inGameNote)),
      ui.card({ title: "До и после подготовки", icon: "chart" }, h("div", { class: "sc-runs" }, runsTable), runsFoot,
        h("p", { class: "sc-note muted" }, TEXT.compareNote))));

    /** A run's numbers from a history entry (nested blocks) or a flattened row of /api/shaders/runs. */
    function runRow(run) {
      const r = o(run);
      const scene = o(r.scene);
      const pipes = o(r.pipelines);
      const lows = o(r.memory_lows);
      const prepared = o(r.prepared);
      const describe = o(r.describe);
      const compiled = first(r.compiled, pipes.compiled);
      const made = first(r.made, pipes.made);
      const loaded = first(r.loaded, pipes.loaded);
      const fromParts = first(r.from_parts, pipes.from_parts);
      const taken = total(loaded, fromParts);
      let hit = first(r.cache_hit);
      if (hit === null && known(compiled) && known(taken) && taken + compiled > 0) {
        hit = taken / (taken + compiled);
      } else if (hit === null && !known(compiled) && known(loaded) && known(made) && loaded + made > 0) {
        hit = loaded / (loaded + made);
      }
      const ready = first(prepared.ready, r.ready);
      const needed = first(prepared.needed, r.needed);
      const mode = words(prepared.mode, r.mode);
      const profile = words(r.profile_name, describe.profile_name);
      const consoleId = words(r.console, describe.console);
      return {
        when: first(r.when, r.started),
        profile: [profile, consoleId ? fmt.consoleName(consoleId) : null,
          (describe.ray_tracing === true || r.ray_tracing === true) ? "трассировка лучей" : null]
          .filter(Boolean).join(", ") || null,
        mode: mode ? (MODE_SHORT[mode] || mode) : null,
        ready: known(ready) && known(needed) && needed > 0
          ? `${fmt.share(ready / needed)} (${fmt.int(ready)} из ${fmt.int(needed)})` : null,
        fps: first(r.fps_average, scene.fps_average),
        low1: first(r.fps_1_percent_low, scene.fps_1_percent_low),
        low01: first(r.fps_01_percent_low, scene.fps_01_percent_low),
        frame: first(r.frame_ms_median, scene.frame_ms_median),
        freezes: first(r.frames_of_250_ms_or_more, scene.frames_of_250_ms_or_more),
        compiled, made, loaded, fromParts, taken, hit,
        slow: first(r.compiled_slow, pipes.compiled_slow),
        waited: first(r.waited_ms, pipes.waited_ms),
        compiledText: known(compiled) ? fmt.int(compiled) : (known(made) ? `${fmt.int(made)}*` : null),
        dropped: first(r.dropped_not_made, pipes.dropped_not_made),
        commit: first(r.commit_left_mb_min, lows.commit_left_mb),
        vram: first(r.card_used_mb_max, r.smi_used_mb_max, lows.card_used_mb_most),
        world: first(r.scene_ms, o(r.phases).scene),
      };
    }

    function renderRuns() {
      const runs = Array.isArray(data.runs) ? data.runs.filter(obj) : [];
      const rows = runs.map(runRow).sort((a, b) => (first(b.when) || 0) - (first(a.when) || 0));
      runsTable.setRows(rows);
      runsFoot.textContent = rows.some((r) => !known(r.compiled) && known(r.made))
        ? "* — рантайм тех запусков не отделял сборку конвейера от попадания в кэш драйвера: «Собрано в игре» — все "
          + "созданные в игре, а попадание считается только по взятым из библиотеки."
        : "";
      runsFoot.hidden = !runsFoot.textContent;

      const last = rows[0] || null;
      const why = data.runsError ? `${TEXT.noRuns}: ${message(data.runsError)}` : TEXT.noRun;
      lastHead.textContent = last
        ? `${fmt.date(last.when)}${last.profile ? ` · ${last.profile}` : ""}${last.mode ? ` · ${last.mode}` : ""}` : "";
      lastHead.hidden = !last;
      const l = last || {};
      const lack = last ? TEXT.noSc8 : why;
      compiledStat.set({
        value: known(l.compiled) ? fmt.int(l.compiled) : (known(l.made) ? fmt.int(l.made) : null),
        hint: !known(l.compiled) && known(l.made) ? "вместе со взятыми из кэша драйвера: этот запуск их не различал" : "",
        why: last ? "этот запуск такого счёта не записал" : why,
      });
      slowStat.set({ value: known(l.slow) ? fmt.int(l.slow) : null, why: lack });
      takenStat.set({
        value: known(l.taken) ? fmt.int(l.taken) : null,
        hint: [known(l.loaded) ? `из библиотеки ${fmt.int(l.loaded)}` : null,
          known(l.fromParts) ? `из частей подготовки ${fmt.int(l.fromParts)}` : null].filter(Boolean).join(", "),
        why: last ? "этот запуск такого счёта не записал" : why,
      });
      hitStat.set({
        value: known(l.hit) ? fmt.num(Math.floor(l.hit * 1000) / 10, 1, { trim: true }) : null,
        hint: known(l.hit) && !known(l.compiled) ? "по загруженным и созданным в игре: кэш драйвера не отделён" : "",
        why: last ? "этот запуск такого счёта не записал" : why,
      });
      waitStat.set({ value: known(l.waited) ? fmt.ms(l.waited) : null,
        hint: known(l.waited) ? "сколько потоки игры ждали конвейеры, в сумме" : "",
        why: last ? "этот запуск такого счёта не записал" : why });
      droppedStat.set({ value: known(l.dropped) ? fmt.int(l.dropped) : null, why: lack,
        tone: known(l.dropped) && l.dropped > 0 ? "warn" : null });
      worldStat.set({ value: known(l.world) ? fmt.durationMs(l.world) : null,
        hint: known(l.world) ? "от старта до игровой сцены" : "",
        why: last ? "этот запуск до сцены не дошёл" : why });
    }

    // ---------------------------------------------------------------- everything at once

    function renderTop() {
      topBanners.replaceChildren();
      if (data.ovError) {
        // A backend without the overview yet (the foundation's stub) says why in its state; else the error itself.
        const own = words(o(stateNow().shaders).why);
        const missing = data.ovError.status === 404 || data.ovError.status === 503;
        topBanners.append(ui.banner({
          kind: "warn", title: "Сведений о кэше пока нет",
          text: missing && own ? own
            : `Лаунчер не прислал отчёты рантайма о шейдерах (${message(data.ovError)}). Числа ниже появятся, `
              + "когда они будут.",
        }));
      } else if (data.ov && data.ov.available === false) {
        topBanners.append(ui.banner({ kind: "info", title: "Сведений о кэше пока нет",
          text: words(data.ov.why) || "Лаунчер не нашёл отчётов рантайма о шейдерах." }));
      }
      const now = phase();
      if (now.game) {
        topBanners.append(ui.banner({ kind: "info", text: "Игра запущена: проверки и изменения кэша подождут её конца; "
          + "числа о готовности — с последней проверки." }));
      }
    }

    function render() {
      if (ctx.signal.aborted) {
        return;
      }
      renderTop();
      renderReadiness();
      renderKinds();
      renderPrepare();
      renderResources();
      renderCache();
    }

    // ---------------------------------------------------------------- live

    ctx.on("sample", (sample) => {
      data.sample = obj(sample);
      renderResources();
    });
    ctx.on("shaders", (event) => {
      data.governor = obj(event);
      renderPrepare();
      renderResources();
      loadOverview().catch(() => null);
    });
    ctx.on("run", (snapshot) => {
      const before = phase();
      liveRun = obj(snapshot);
      const after = phase();
      if (before.busy !== after.busy || before.stage !== after.stage) {
        loadOverview().catch(() => null);
        if (before.busy && !after.busy) {
          loadRuns();
        }
      }
      render();
    });
    ctx.on("state", () => {
      liveRun = null;
      render();
    });
    // While a preparation runs, the overview again; once more when it stops (its status file no longer rewritten),
    // so that the buttons it blocked and its progress do not wait for another event.
    let wasBusy = false;
    ctx.every(POLL_MS, () => {
      const busy = Boolean(phase().preparing || translating() || warmActive());
      if (busy || wasBusy) {
        loadOverview().catch(() => null);
      }
      wasBusy = busy;
    });

    // ---------------------------------------------------------------- first load

    render();
    renderRuns();
    await Promise.all([loadOverview(), loadRuns()]);
    return () => {};
  },
};
