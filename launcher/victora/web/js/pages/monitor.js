// VICTORA Engine Launcher — page "Мониторинг" (owner: MONITOR).
// Live charts of this PC and of the game, one sample a second (backend/hardware.py: GET /api/hardware/history and
// the "sample" events). Every number shown is a measurement; where there is none the page shows the em dash and why.
// FPS is always the scene's: logos, films and menus are named as such and never counted as the game's frame rate.
// Nothing here closes a program or changes a setting of the PC: the memory table is for the reader to act on.

const KEEP = 900;          // samples kept in the page: as many as the backend keeps (15 minutes)
const GAP = 2.5;           // seconds between two samples over which a chart line breaks (the launcher was not sampling)
const PREF_SPAN = "victora.monitor.span";
const SPANS = [
  { value: 60, label: "1 мин", lead: "Последняя минута" },
  { value: 300, label: "5 мин", lead: "Последние 5 минут" },
  { value: 900, label: "15 мин", lead: "Последние 15 минут" },
];
// What a long frame stood for: the runner's own names (state.runner.causes) are used; these stand in while it has
// not said them, in the same words.
const CAUSES = {
  pipelines: "Сборка шейдеров",
  memory: "Память (подкачка)",
  submitting_thread: "Поток отправки (CPU)",
  card: "Видеокарта",
  title: "Сама игра",
};
const PAGE_MODES = {
  auto: "управляет Windows (на всех дисках)",
  system: "размер выбирает Windows",
  custom: "задан диапазон: может расти",
  fixed: "фиксированный размер",
  none: "нет",
};

const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const toGb = (mb) => (isNum(mb) ? mb / 1024 : null);
const gameOf = (sample) => (sample && sample.game) || null;
const own = (sample, key) => (sample && isNum(sample[key]) ? sample[key] : null);
const ofGame = (sample, key) => {
  const game = gameOf(sample);
  return game && isNum(game[key]) ? game[key] : null;
};

function readSpan() {
  try {
    const value = Number(window.localStorage.getItem(PREF_SPAN));
    return SPANS.some((span) => span.value === value) ? value : 300;
  } catch {
    return 300;
  }
}

function saveSpan(value) {
  try {
    window.localStorage.setItem(PREF_SPAN, String(value));
  } catch {
    // a per-viewer convenience: without storage the page opens on five minutes
  }
}

/** [[t, v], ...] of one series; a null where samples are missing, so that the line breaks there. */
function linePoints(samples, get) {
  const points = [];
  let before = null;
  for (const sample of samples) {
    if (before !== null && sample.t - before > GAP) {
      points.push([before + 1, null]);
    }
    const value = get(sample);
    points.push([sample.t, isNum(value) ? value : null]);
    before = sample.t;
  }
  return points;
}

/** Least, most and mean of the numbers `get` gives over the samples. */
function summary(samples, get) {
  let least = Infinity;
  let most = -Infinity;
  let sum = 0;
  let count = 0;
  for (const sample of samples) {
    const value = get(sample);
    if (isNum(value)) {
      least = Math.min(least, value);
      most = Math.max(most, value);
      sum += value;
      count += 1;
    }
  }
  return count ? { least, most, mean: sum / count, count } : { least: null, most: null, mean: null, count: 0 };
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function stamp(seconds, forFile = false) {
  const d = new Date(seconds * 1000);
  const day = `${d.getFullYear()}${forFile ? "" : "-"}${pad(d.getMonth() + 1)}${forFile ? "" : "-"}${pad(d.getDate())}`;
  const time = `${pad(d.getHours())}${forFile ? "" : ":"}${pad(d.getMinutes())}${forFile ? "" : ":"}${pad(d.getSeconds())}`;
  return `${day}${forFile ? "-" : " "}${time}`;
}

// The columns of "Экспорт CSV": what was measured, in the units it was measured in.
const CSV_COLUMNS = [
  ["Время", (s) => stamp(s.t)],
  ["Процессор всего, %", (s) => own(s, "cpu_percent")],
  ["Самый занятый поток, %", (s) => own(s, "cpu_busiest")],
  ["ОЗУ занято, МБ", (s) => own(s, "ram_used_mb")],
  ["ОЗУ всего, МБ", (s) => own(s, "ram_total_mb")],
  ["Выделено (commit), МБ", (s) => own(s, "commit_used_mb")],
  ["Предел выделения, МБ", (s) => own(s, "commit_limit_mb")],
  ["Загрузка видеокарты, %", (s) => own(s, "gpu_percent")],
  ["Видеопамять занято, МБ", (s) => own(s, "vram_used_mb")],
  ["Видеопамять всего, МБ", (s) => own(s, "vram_total_mb")],
  ["Температура видеокарты, °C", (s) => own(s, "gpu_temp_c")],
  ["Питание видеокарты, Вт", (s) => own(s, "gpu_power_w")],
  ["Вентилятор видеокарты, %", (s) => own(s, "gpu_fan_percent")],
  ["Частота видеокарты, МГц", (s) => own(s, "gpu_clock_mhz")],
  ["Игра: сцена (1) или заставки и меню (0)", (s) => (gameOf(s) && gameOf(s).first_frame ? (gameOf(s).scene ? 1 : 0) : null)],
  ["FPS сцены", (s) => ofGame(s, "fps")],
  ["Кадр сцены, мс", (s) => ofGame(s, "frame_ms")],
  ["Поток отправки, мс", (s) => ofGame(s, "thread_ms")],
  ["Ожидание карты, мс", (s) => ofGame(s, "card_wait_ms")],
  ["Карта занята, %", (s) => ofGame(s, "card_busy_percent")],
  ["Шейдеров в очереди", (s) => ofGame(s, "queued")],
  ["Вызовов отрисовки", (s) => ofGame(s, "draws")],
  ["Видеопамять игры, МБ", (s) => ofGame(s, "card_used_mb")],
  ["Бюджет видеопамяти игры, МБ", (s) => ofGame(s, "card_budget_mb")],
  ["Свободно для выделения по данным игры, МБ", (s) => ofGame(s, "commit_left_mb")],
];

function csvCell(value) {
  if (value === null || value === undefined) {
    return "";
  }
  const text = typeof value === "number" ? String(value).replace(".", ",") : String(value);
  return /[;"\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export default {
  id: "monitor",
  title: "Мониторинг",
  icon: "activity",
  order: 60,

  mount(el, ctx) {
    const { ui, fmt, api } = ctx;
    const { h } = ui;

    let span = readSpan();
    let paused = false;
    let frozen = null;          // the samples shown while paused
    let samples = [];           // oldest first, KEEP at the most
    let latest = null;          // the newest sample, with its live-only parts (cores, reasons)
    let sensorNames = null;     // [{id, name, source}] from the backend
    let sensorsKey = "";
    let factsShownAt = null;    // read_at of the facts on the card
    let frame = 0;
    const cards = [];

    // ------------------------------------------------------------ what "Сейчас" says when there is no number

    function whyGame(sample) {
      const game = gameOf(sample);
      if (!sample) {
        return "замеров ещё нет";
      }
      if (!game) {
        return (sample.why && sample.why.game) || "Игра не запущена";
      }
      if (!game.first_frame) {
        return "игра запускается: кадров ещё нет";
      }
      return game.scene ? "нет данных" : "сейчас заставки и меню (не FPS игры)";
    }

    const whyOf = (key) => (sample) => (sample && sample.why && sample.why[key]) || (sample ? "нет данных" : "замеров ещё нет");

    const SPECS = [
      {
        id: "fps", title: "FPS сцены", icon: "gauge", unit: "кадр/с", yMin: 0,
        subtitle: "Только кадры игровой сцены: заставки и меню не в счёт",
        series: [{ name: "FPS сцены", color: "accent", get: (s) => ofGame(s, "fps") }],
        text: (v) => fmt.fps(v), why: whyGame,
      },
      {
        id: "frame", title: "Время кадра", icon: "clock", unit: "мс", yMin: 0,
        subtitle: "Кадр сцены и работа потока, который отправляет его видеокарте",
        series: [
          { name: "Кадр", color: "accent", get: (s) => ofGame(s, "frame_ms") },
          { name: "Поток отправки", color: "info", fill: false, get: (s) => ofGame(s, "thread_ms") },
        ],
        text: (v) => fmt.num(v, v < 10 ? 1 : 0), why: whyGame,
      },
      {
        id: "cpu", title: "Процессор", icon: "cpu", unit: "%", yMin: 0, yMax: 100,
        subtitle: "Загрузка всего процессора и самого занятого потока",
        series: [
          { name: "Всего", color: "accent", get: (s) => own(s, "cpu_percent") },
          { name: "Самый занятый поток", color: "warn", fill: false, get: (s) => own(s, "cpu_busiest") },
        ],
        text: (v) => fmt.num(v, 0), why: whyOf("cpu_percent"),
        hint: (s) => (isNum(own(s, "cpu_busiest")) ? `самый занятый поток ${fmt.percent(s.cpu_busiest)}` : undefined),
      },
      {
        id: "gpu", title: "Видеокарта", icon: "gpu", unit: "%", yMin: 0, yMax: 100,
        subtitle: "Загрузка по данным nvidia-smi",
        series: [{ name: "Загрузка", color: "accent", get: (s) => own(s, "gpu_percent") }],
        text: (v) => fmt.num(v, 0), why: whyOf("gpu_percent"),
      },
      {
        id: "ram", title: "Память ПК", icon: "memory", unit: "ГБ", yMin: 0,
        subtitle: "Занятая ОЗУ и выделенная память (ОЗУ и файл подкачки вместе, в Windows — commit) с её пределом",
        series: [
          { name: "ОЗУ занято", color: "accent", get: (s) => toGb(own(s, "ram_used_mb")) },
          { name: "Выделено", color: "info", fill: false, get: (s) => toGb(own(s, "commit_used_mb")) },
          { name: "Предел выделения", color: "text-3", fill: false, width: 1, get: (s) => toGb(own(s, "commit_limit_mb")) },
        ],
        text: (v) => fmt.num(v, 1), why: whyOf("ram"),
        hint: (s) => (isNum(own(s, "ram_total_mb")) ? `из ${fmt.gb(s.ram_total_mb)} ОЗУ` : undefined),
      },
      {
        id: "vram", title: "Видеопамять", icon: "layers", unit: "ГБ", yMin: 0,
        subtitle: "Вся занятая на карте (nvidia-smi) и то, что держит игра, с её бюджетом",
        series: [
          { name: "Занято на карте", color: "accent", get: (s) => toGb(own(s, "vram_used_mb")) },
          { name: "Игра", color: "info", fill: false, get: (s) => toGb(ofGame(s, "card_used_mb")) },
          { name: "Бюджет игры", color: "text-3", fill: false, width: 1, get: (s) => toGb(ofGame(s, "card_budget_mb")) },
        ],
        text: (v) => fmt.num(v, 1), why: whyOf("vram_used_mb"),
        hint: (s) => (isNum(own(s, "vram_total_mb")) ? `из ${fmt.gb(s.vram_total_mb)}` : undefined),
      },
      {
        id: "temp", title: "Температура видеокарты", icon: "thermometer", unit: "°C",
        subtitle: "Датчик карты по данным nvidia-smi",
        series: [{ name: "Температура", color: "warn", get: (s) => own(s, "gpu_temp_c") }],
        text: (v) => fmt.num(v, 0), why: whyOf("gpu_temp_c"),
      },
      {
        id: "power", title: "Питание видеокарты", icon: "bolt", unit: "Вт", yMin: 0,
        subtitle: "Потребление карты по данным nvidia-smi",
        series: [{ name: "Питание", color: "info", get: (s) => own(s, "gpu_power_w") }],
        text: (v) => fmt.num(v, 0), why: whyOf("gpu_power_w"),
      },
    ];

    // ------------------------------------------------------------ the header

    const spanControl = ui.segmented({
      options: SPANS.map(({ value, label, lead }) => ({ value, label, title: lead })), value: span, size: "s",
      ariaLabel: "Период графиков",
      onChange: (value) => {
        span = value;
        saveSpan(value);
        describeCharts();
        draw();
      },
    });
    const pauseButton = ui.button({
      label: "Пауза", icon: "pause", title: "Остановить прокрутку графиков: замеры при этом продолжаются",
      onClick: () => setPaused(true),
    });
    const resumeButton = ui.button({ label: "Продолжить", icon: "play", onClick: () => setPaused(false) });
    resumeButton.hidden = true;
    const exportButton = ui.button({
      label: "Экспорт CSV", icon: "download", title: "Сохранить замеры, что видны на графиках, в файл CSV",
      onClick: () => exportCsv(),
    });

    el.append(ui.pageHeader({
      title: "Мониторинг",
      subtitle: "Нагрузка этого ПК и показатели игры раз в секунду. Всё здесь измерено: где числа нет, сказано почему.",
      actions: [spanControl, pauseButton, resumeButton, exportButton],
    }));

    // ------------------------------------------------------------ the game now

    const statusSlot = h("div", { class: "monitor-game__status" });
    const fpsStat = ui.stat({ label: "FPS сцены", unit: "кадр/с", size: "xl", tone: "gradient", why: "Игра не запущена" });
    const frameStat = ui.stat({ label: "Кадр", unit: "мс", size: "s" });
    const threadStat = ui.stat({ label: "Поток отправки", unit: "мс", size: "s", hint: "работа процессора над кадром" });
    const busyStat = ui.stat({ label: "Видеокарта занята", unit: "%", size: "s", hint: "доля кадра" });
    const waitStat = ui.stat({ label: "Ожидание видеокарты", unit: "мс", size: "s" });
    const queuedStat = ui.stat({ label: "Шейдеров в очереди", size: "s", hint: "конвейеры (PSO) в очереди сборки" });
    const drawsStat = ui.stat({ label: "Вызовов отрисовки", size: "s" });
    const share = ui.progress({ label: "Поток отправки в кадре", size: "s" });
    const notes = h("div", { class: "monitor-notes" });
    const runStats = {
      fps_average: ui.stat({ label: "Среднее", unit: "кадр/с", size: "s", plain: true }),
      fps_median: ui.stat({ label: "Медиана", unit: "кадр/с", size: "s", plain: true }),
      fps_1_percent_low: ui.stat({ label: "1\u00a0% худших кадров", unit: "кадр/с", size: "s", plain: true,
        hint: "средний FPS самых медленных 1\u00a0% кадров сцены" }),
      fps_01_percent_low: ui.stat({ label: "0,1\u00a0% худших кадров", unit: "кадр/с", size: "s", plain: true }),
      frame_ms_longest: ui.stat({ label: "Самый долгий кадр", size: "s", plain: true }),
      frames_of_250_ms_or_more: ui.stat({ label: "Кадров от 250 мс", size: "s", plain: true }),
    };
    const causes = h("div", { class: "monitor-causes" });
    const runTile = ui.card({ tile: true, title: "Сцена за весь запуск", icon: "history" },
      h("div", { class: "monitor-run" }, Object.values(runStats)), causes);

    const live = h("div", { class: "monitor-game" },
      h("div", { class: "monitor-game__hero" }, fpsStat, statusSlot),
      h("div", { class: "monitor-game__body" },
        h("div", { class: "monitor-game__stats" }, frameStat, threadStat, busyStat, waitStat, queuedStat, drawsStat),
        share, notes));
    const idle = ui.emptyState({
      icon: "gauge",
      title: "Игра не запущена",
      text: "FPS сцены, время кадра и шейдеры в очереди появятся здесь, когда игра начнёт рисовать; графики "
        + "нагрузки ПК ниже идут и без неё.",
      action: ui.button({ label: "К запуску", icon: "play", onClick: () => ctx.go("home") }),
    });
    live.hidden = true;
    runTile.hidden = true;
    const gameCard = ui.card({
      title: "Игра сейчас", icon: "activity",
      subtitle: "По её собственному отчёту (run-status.json), раз в секунду",
    }, idle, live, runTile);
    el.append(gameCard);

    function note(tone, iconName, textValue, action) {
      return h("div", { class: "monitor-note", "data-tone": tone },
        ctx.icon(iconName), h("span", { class: "monitor-note__text" }, textValue), action || null);
    }

    function paintGame(sample) {
      const game = gameOf(sample);
      idle.hidden = Boolean(game);
      live.hidden = !game;
      if (!game) {
        runTile.hidden = true;
        statusSlot.replaceChildren();
        return;
      }
      const chips = [];
      if (!game.first_frame) {
        chips.push(ui.chip({ label: `Запуск: стадия «${game.phase || "—"}»`, icon: "clock", tone: "info" }));
      } else if (isNum(game.stalled_ms)) {
        chips.push(ui.chip({ label: `Нет нового кадра уже ${fmt.ms(game.stalled_ms)}`, icon: "alert", tone: "warn" }));
      } else if (game.scene) {
        chips.push(ui.chip({ label: "Игровая сцена", icon: "check", tone: "ok" }));
      } else {
        const menu = isNum(game.menu_fps) ? `: ${fmt.fps(game.menu_fps)} кадр/с` : "";
        chips.push(ui.chip({ label: `Заставки и меню${menu} (не FPS игры)`, icon: "image", tone: "info" }));
      }
      if (isNum(game.uptime_ms)) {
        chips.push(ui.chip({ label: `Идёт ${fmt.durationMs(game.uptime_ms)}`, icon: "clock" }));
      }
      statusSlot.replaceChildren(...chips);

      const why = whyGame(sample);
      fpsStat.set({ value: isNum(game.fps) ? fmt.fps(game.fps) : null, why });
      frameStat.set({ value: isNum(game.frame_ms) ? fmt.num(game.frame_ms, game.frame_ms < 10 ? 1 : 0) : null, why });
      threadStat.set({ value: isNum(game.thread_ms) ? fmt.num(game.thread_ms, 1) : null, why });
      busyStat.set({ value: isNum(game.card_busy_percent) ? fmt.num(game.card_busy_percent, 0) : null,
        why: game.scene ? "игра не сообщила" : why });
      waitStat.set({ value: isNum(game.card_wait_ms) ? fmt.num(game.card_wait_ms, 1) : null, why });
      queuedStat.set({ value: isNum(game.queued) ? fmt.int(game.queued) : null, why: "игра не сообщила" });
      drawsStat.set({ value: isNum(game.draws) ? fmt.int(game.draws) : null, why });

      if (isNum(game.thread_ms) && isNum(game.frame_ms) && game.frame_ms > 0) {
        share.hidden = false;
        share.set({ value: Math.min(1, game.thread_ms / game.frame_ms),
          text: `${fmt.num(game.thread_ms, 1)} из ${fmt.num(game.frame_ms, 1)} мс` });
      } else {
        share.hidden = true;
      }

      const lines = [];
      if (isNum(game.queued) && game.queued > 0) {
        lines.push(note("info", "layers", `Идёт сборка шейдеров: ${fmt.count(game.queued, "шейдер", "шейдера", "шейдеров")} в очереди (конвейеры PSO). Подтормаживания в это время ожидаемы; собранное сохраняется на следующие запуски.`));
      }
      if (isNum(game.commit_left_mb) && game.commit_left_mb < 1536) {
        lines.push(note("bad", "alert", `Выделяемой памяти почти не осталось: ${fmt.mb(game.commit_left_mb)}. Windows начнёт отказывать в памяти; закройте другие программы.`));
      }
      if (game.scene && isNum(game.card_busy_percent) && game.card_busy_percent >= 90) {
        lines.push(note("warn", "gpu", `Видеокарта занята ${fmt.percent(game.card_busy_percent)} кадра. Попробуйте более лёгкую картинку (профиль «Производительность», меньшая дальность прорисовки) и сравните здесь же: на этом ПК это ещё не измерено.`,
          ui.button({ label: "Графика", icon: "sliders", size: "s", kind: "ghost", onClick: () => ctx.go("graphics") })));
      } else if (game.scene && isNum(game.thread_ms) && isNum(game.frame_ms) && game.frame_ms > 0
          && game.thread_ms / game.frame_ms >= 0.8 && (!isNum(game.card_busy_percent) || game.card_busy_percent < 85)) {
        lines.push(note("info", "cpu", `Кадр упирается в поток отправки на процессоре (${fmt.num(game.thread_ms, 1)} из ${fmt.num(game.frame_ms, 1)} мс), а не в видеокарту. Попробуйте лёгкий набор игры и меньшую дальность прорисовки: они уменьшают число отрисовок, которые отправляет этот поток. На этом ПК это ещё не измерено — сравните здесь же.`,
          ui.button({ label: "Графика", icon: "sliders", size: "s", kind: "ghost", onClick: () => ctx.go("graphics") })));
      }
      notes.replaceChildren(...lines);
      notes.hidden = !lines.length;

      const run = game.run;
      runTile.hidden = !run;
      if (run) {
        for (const [key, statEl] of Object.entries(runStats)) {
          const value = run[key];
          let shown = null;
          if (isNum(value)) {
            shown = key === "frame_ms_longest" ? fmt.ms(value)
              : key === "frames_of_250_ms_or_more" ? fmt.int(value) : fmt.fps(value);
          }
          statEl.set({ value: shown, why: key === "fps_01_percent_low" ? "эта сборка игры такой цифры не пишет" : "нет данных" });
        }
        const counted = Object.entries(game.long_by_cause || {}).filter(([, count]) => count > 0);
        const names = ((ctx.state() || {}).runner || {}).causes || CAUSES;
        const causeName = (cause) => String(names[cause] || CAUSES[cause] || cause);
        causes.replaceChildren(...(counted.length
          ? [h("span", { class: "monitor-causes__label" }, "Долгие кадры по причинам:"),
            ...counted.map(([cause, count]) => ui.chip({ label: `${causeName(cause)}: ${fmt.int(count)}` }))]
          : [h("span", { class: "monitor-causes__label" }, "Долгих кадров не было.")]));
      }
    }

    // ------------------------------------------------------------ the charts

    const pausedChip = ui.chip({ label: "Пауза: графики стоят, замеры идут", icon: "pause", tone: "warn" });
    pausedChip.hidden = true;
    const chartsBanner = h("div");
    const chartGrid = h("div", { class: ["grid", "monitor-charts"] });
    const chartsSection = ui.section({ title: "Графики", actions: pausedChip }, chartsBanner, chartGrid);
    const chartsLead = h("p", { class: "section__description" });
    chartsSection.querySelector(".section__text").append(chartsLead);
    el.append(chartsSection);

    function describeCharts() {
      const lead = (SPANS.find((s) => s.value === span) || SPANS[1]).lead;
      chartsLead.textContent = `${lead}, замер раз в секунду. Мин., среднее и макс. — за выбранный период.`;
    }
    describeCharts();

    const coresEl = h("div", { class: "monitor-cores", role: "img", "aria-label": "Загрузка потоков процессора" });
    const clockStat = ui.stat({ label: "Частота", unit: "МГц", size: "s", plain: true });
    const fanStat = ui.stat({ label: "Вентилятор", unit: "%", size: "s", plain: true });

    for (const spec of SPECS) {
      const chartEl = ui.chart({
        height: "11rem", legend: true, unit: spec.unit, yMin: spec.yMin, yMax: spec.yMax,
        label: spec.title, emptyText: "Данных пока нет",
        series: spec.series.map((s) => ({ name: s.name, color: s.color, fill: s.fill, width: s.width, points: [] })),
      });
      const now = ui.stat({ label: "Сейчас", unit: spec.unit, size: "s" });
      const least = ui.stat({ label: "Мин", unit: spec.unit, size: "s" });
      const mean = ui.stat({ label: "Среднее", unit: spec.unit, size: "s" });
      const most = ui.stat({ label: "Макс", unit: spec.unit, size: "s" });
      const extra = spec.id === "cpu" ? h("div", { class: "monitor-extra" },
        h("div", { class: "monitor-extra__label" }, "Потоки процессора сейчас"), coresEl)
        : spec.id === "gpu" ? h("div", { class: "monitor-extra monitor-extra--row" }, clockStat, fanStat) : null;
      const cardEl = ui.card({ title: spec.title, subtitle: spec.subtitle, icon: spec.icon, class: "monitor-chart" },
        chartEl, h("div", { class: "monitor-figures" }, now, least, mean, most), extra);
      chartGrid.append(cardEl);
      cards.push({ spec, chartEl, now, least, mean, most });
    }

    function paintCores(sample) {
      const list = sample && Array.isArray(sample.cpu_cores) ? sample.cpu_cores : null;
      if (!list || !list.length) {
        if (!coresEl.querySelector(".dim")) {
          coresEl.replaceChildren(h("span", { class: "dim" }, (sample && sample.why && sample.why.cpu_percent) || "нет данных"));
        }
        coresEl.setAttribute("aria-label", "Загрузка потоков процессора: нет данных");
        return;
      }
      if (coresEl.childElementCount !== list.length || coresEl.querySelector(".dim")) {
        coresEl.replaceChildren(...list.map(() => h("span", { class: "monitor-cores__bar" },
          h("span", { class: "monitor-cores__fill" }))));
      }
      list.forEach((value, index) => {
        const bar = coresEl.children[index];
        bar.style.setProperty("--load", `${isNum(value) ? Math.max(0, Math.min(100, value)) : 0}%`);
        bar.dataset.hot = isNum(value) && value >= 90 ? "true" : "false";
        bar.title = `Поток ${index + 1}: ${fmt.percent(value)}`;
      });
      coresEl.setAttribute("aria-label", `Загрузка потоков процессора: ${list.map((v) => fmt.percent(v)).join(", ")}`);
    }

    function paintGpuExtra(sample) {
      clockStat.set({ value: isNum(own(sample, "gpu_clock_mhz")) ? fmt.int(sample.gpu_clock_mhz) : null,
        why: whyOf("gpu_clock_mhz")(sample) });
      fanStat.set({ value: isNum(own(sample, "gpu_fan_percent")) ? fmt.num(sample.gpu_fan_percent, 0) : null,
        why: whyOf("gpu_fan_percent")(sample) });
    }

    function view() {
      const data = paused && frozen ? frozen : samples;
      const last = data.length ? data[data.length - 1] : null;
      const end = last ? last.t : Date.now() / 1000;
      const start = end - span;
      return { last, start, end, shown: data.filter((s) => s.t > start) };
    }

    function draw() {
      frame = 0;
      const { last, start, end, shown } = view();
      const current = paused ? last : (latest || last);
      for (const item of cards) {
        const { spec } = item;
        const why = spec.why(current);
        item.chartEl.update({
          xMin: start, xMax: end,
          emptyText: why && why !== "нет данных" ? why : "Данных пока нет",
          series: spec.series.map((s) => ({
            name: s.name, color: s.color, fill: s.fill, width: s.width, points: linePoints(shown, s.get),
          })),
        });
        const get = spec.series[0].get;
        const nowValue = current ? get(current) : null;
        item.now.set({ value: isNum(nowValue) ? spec.text(nowValue) : null, why,
          hint: spec.hint && isNum(nowValue) ? spec.hint(current) : undefined });
        const figures = summary(shown, get);
        const missing = shown.length ? "нет замеров в окне" : "замеров ещё нет";
        item.least.set({ value: figures.count ? spec.text(figures.least) : null, why: missing });
        item.mean.set({ value: figures.count ? spec.text(figures.mean) : null, why: missing });
        item.most.set({ value: figures.count ? spec.text(figures.most) : null, why: missing });
      }
    }

    function schedule() {
      if (!frame && !paused) {
        frame = requestAnimationFrame(draw);
      }
    }

    function setPaused(on) {
      paused = on;
      frozen = on ? samples.slice() : null;
      pauseButton.hidden = on;
      resumeButton.hidden = !on;
      pausedChip.hidden = !on;
      (on ? resumeButton : pauseButton).focus();
      draw();
    }

    function add(sample) {
      if (!sample || !isNum(sample.t)) {
        return;
      }
      const last = samples[samples.length - 1];
      if (last && sample.t <= last.t) {
        return;
      }
      samples.push(sample);
      if (samples.length > KEEP) {
        samples.splice(0, samples.length - KEEP);
      }
    }

    function exportCsv() {
      const { shown } = view();
      if (!shown.length) {
        ctx.toast("Сохранять нечего: в окне графиков нет замеров.", "warn");
        return;
      }
      const lines = [CSV_COLUMNS.map(([name]) => csvCell(name)).join(";")];
      for (const sample of shown) {
        lines.push(CSV_COLUMNS.map(([, get]) => csvCell(get(sample))).join(";"));
      }
      const blob = new Blob(["﻿", lines.join("\r\n"), "\r\n"], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const name = `victora-monitor-${stamp(shown[shown.length - 1].t, true)}.csv`;
      const link = h("a", { href: url, download: name, class: "visually-hidden", tabindex: "-1" }, name);
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      ctx.toast(`Сохранено ${fmt.count(shown.length, "замер", "замера", "замеров")}: ${name} (папка загрузок).`, "ok");
    }

    // ------------------------------------------------------------ memory: who holds it, what stands in the way

    const ramStat = ui.stat({ label: "Свободно ОЗУ", unit: "ГБ", size: "s" });
    const commitStat = ui.stat({ label: "Свободно для выделения", unit: "ГБ", size: "s" });
    const procBanner = h("div");
    const procTable = ui.table({
      dense: true,
      caption: "Программы, которые занимают больше всего памяти",
      sort: { key: "private_mb", dir: "desc" },
      empty: "Программ с заметной памятью нет.",
      columns: [
        {
          key: "name", label: "Программа", sortable: true,
          sortValue: (row) => row.name.toLowerCase(),
          render: (row) => h("span", { class: "monitor-proc" },
            h("span", { class: "monitor-proc__name", title: row.name }, row.name),
            row.count > 1 ? ui.badge(`×${row.count}`) : null,
            row.kind === "game" ? ui.badge("игра", "accent") : null,
            row.kind === "system" ? ui.badge("Windows") : null),
        },
        {
          key: "private_mb", label: "Выделено (commit)", align: "right", nowrap: true, sortable: true,
          sortValue: (row) => (isNum(row.private_mb) ? row.private_mb : -1),
          render: (row) => (isNum(row.private_mb) ? ui.num(fmt.mb(row.private_mb)) : null),
        },
        {
          key: "ws_mb", label: "В ОЗУ", align: "right", nowrap: true, sortable: true,
          sortValue: (row) => (isNum(row.ws_mb) ? row.ws_mb : -1),
          render: (row) => (isNum(row.ws_mb) ? ui.num(fmt.mb(row.ws_mb)) : null),
        },
      ],
    });
    const procLoading = ui.skeleton({ lines: 4 });
    procTable.hidden = true;
    const procAdvice = h("p", { class: "monitor-advice" });
    const procFoot = h("span", { class: "dim" }, "Список ещё не получен.");
    const procCard = ui.card({
      title: "Память: кто занимает", icon: "memory",
      subtitle: "Программы по имени, больше всего выделенной памяти сверху",
      actions: ui.iconButton({ icon: "refresh", label: "Обновить список", onClick: () => loadProcesses(true) }),
      footer: procFoot,
    }, h("div", { class: "monitor-figures monitor-figures--two" }, ramStat, commitStat), procBanner, procLoading,
    procTable, procAdvice);

    const warnList = h("div", { class: "monitor-warnings" }, ui.skeleton({ lines: 2 }));
    const warnCard = ui.card({
      title: "Перед запуском", icon: "shield",
      subtitle: "Что на этом ПК мешает запуску сейчас",
      footer: h("span", { class: "dim" }, "Проверяется каждые 15 секунд. Скрипт запуска проверяет то же самое ещё раз и останавливает запуск, которому не хватит памяти."),
    }, warnList);

    el.append(ui.section({
      title: "Память",
      description: "Выделяемая память — ОЗУ плюс файл подкачки (в Windows это commit): игре её нужно больше, чем "
        + "ОЗУ. Лаунчер ничего не закрывает и файл подкачки не меняет: это сведения, чтобы решить самому.",
    }, h("div", { class: ["grid", "monitor-memory"] }, procCard, warnCard)));

    async function loadProcesses(fresh = false) {
      try {
        const data = await api.get("/api/hardware/processes", { limit: 12, fresh: fresh ? 1 : null },
          { signal: ctx.signal });
        procBanner.replaceChildren();
        procLoading.hidden = true;
        procTable.hidden = false;
        procTable.setRows(data.programs || []);
        const memory = data.memory;
        const need = data.need || {};
        if (memory) {
          // To the tenth they are shown with (as the backend and the start script compare them).
          const ram = Math.round(memory.ram_free_mb / 102.4) / 10;
          const commit = Math.round(memory.commit_free_mb / 102.4) / 10;
          const running = data.game_runs ? " · уже с игрой" : "";
          ramStat.set({ value: fmt.num(ram, 1),
            hint: `из ${fmt.gb(memory.ram_total_mb)} · игре нужно ${fmt.num(need.ram_gb, 0)} ГБ${running}`,
            tone: data.game_runs ? undefined : (ram >= need.ram_gb ? "ok" : "warn") });
          commitStat.set({ value: fmt.num(commit, 1),
            hint: `из ${fmt.gb(memory.commit_limit_mb)} · игре нужно ${fmt.num(need.commit_gb, 0)} ГБ${running}`,
            tone: data.game_runs ? undefined : (commit >= need.commit_gb ? "ok" : "warn") });
        } else {
          ramStat.set({ value: null, why: "Windows не ответила" });
          commitStat.set({ value: null, why: "Windows не ответила" });
        }
        procAdvice.textContent = data.advice || "";
        const hidden = data.system_hidden
          ? ` Процессы Windows (${fmt.count(data.system_hidden, "программа", "программы", "программ")}, ${fmt.mb(data.system_private_mb)}) не показаны: их не закрывают.`
          : "";
        const source = data.source === "tasklist" ? " (tasklist: только память в ОЗУ)" : "";
        procFoot.textContent = `Обновлено в ${fmt.time(data.read_at)}${source}.${hidden}`;
      } catch (err) {
        if (err && err.aborted) {
          return;
        }
        procBanner.replaceChildren(ui.banner({ kind: "bad", title: "Список программ не получен", text: err.message }));
        procLoading.hidden = true;
        procTable.hidden = true;
      }
    }

    async function loadWarnings() {
      try {
        const data = await api.get("/api/hardware/warnings", null, { signal: ctx.signal });
        const list = data.warnings || [];
        warnList.replaceChildren(...(list.length
          ? list.map((textValue) => ui.banner({ kind: "warn", text: textValue }))
          : [ui.banner({ kind: "ok", title: "Ничего не мешает",
            text: `Памяти, видеопамяти и места на дисках сейчас хватает для запуска (${data.console_name}).` })]));
      } catch (err) {
        if (err && err.aborted) {
          return;
        }
        warnList.replaceChildren(ui.banner({ kind: "bad", title: "Проверка не выполнилась", text: err.message }));
      }
    }

    // ------------------------------------------------------------ this PC and its sensors

    const factsBody = h("div", { class: "monitor-facts" }, ui.skeleton({ lines: 6 }));
    const factsFoot = h("span", { class: "dim" }, "Сведения собираются…");
    const factsCard = ui.card({
      title: "Этот ПК", icon: "monitor",
      actions: ui.iconButton({ icon: "refresh", label: "Прочитать сведения заново", onClick: () => loadFacts(true) }),
      footer: factsFoot,
    }, factsBody);
    const sensorsBody = h("div", { class: "monitor-sensors" }, ui.skeleton({ lines: 5 }));
    const sensorsCard = ui.card({
      title: "Датчики", icon: "thermometer",
      subtitle: "Откуда берутся числа этой страницы, и каких нет",
    }, sensorsBody);
    el.append(ui.section({ title: "Система" }, h("div", { class: ["grid", "monitor-pc"] }, factsCard, sensorsCard)));

    function mainCard(facts) {
      const list = (facts.gpus || []).filter((card) => card && card.name);
      return list.find((card) => card.vendor === "nvidia" || /nvidia|geforce/i.test(card.name)) || list[0] || null;
    }

    function paintFacts(data) {
      const facts = data.facts;
      if (!facts) {
        factsBody.replaceChildren(ui.banner({
          kind: data.refreshing ? "info" : "bad",
          title: data.refreshing ? "Сведения собираются" : "Сведения не получены",
          text: data.error || "Подождите несколько секунд.",
        }));
        factsFoot.textContent = "";
        return;
      }
      const card = mainCard(facts);
      const others = (facts.gpus || []).filter((g) => g !== card && g && g.name);
      const pages = (facts.page_files || []).map((p) => {
        const size = isNum(p.gb) ? `${fmt.num(p.gb, 1)} ГБ` : "размер не прочитан";
        const range = isNum(p.min_gb) && isNum(p.max_gb) && p.min_gb !== p.max_gb
          ? `, от ${fmt.num(p.min_gb, 1)} до ${fmt.num(p.max_gb, 1)} ГБ` : "";
        return `${p.drive || p.path} ${size}${range}${p.grows ? ", растёт по необходимости" : ", не растёт"}`;
      });
      const pageMode = facts.page_mode ? PAGE_MODES[facts.page_mode] : (facts.page_auto ? PAGE_MODES.auto : null);
      const drives = (facts.drives || []).filter((d) => d && isNum(d.free_gb)).map((d) =>
        `${d.drive} свободно ${fmt.num(d.free_gb, 1)} из ${fmt.num(d.gb, 0)} ГБ`);
      const cores = isNum(facts.cores) ? fmt.count(facts.cores, "ядро", "ядра", "ядер") : null;
      const threads = isNum(facts.threads) ? fmt.count(facts.threads, "поток", "потока", "потоков") : null;
      const driver = card ? (card.driver_nvidia || card.driver || null) : null;
      const os = facts.os || {};
      const rows = [
        ["Процессор", facts.cpu || null, [cores, threads, isNum(facts.cpu_mhz) ? `${fmt.int(facts.cpu_mhz)} МГц` : null]
          .filter(Boolean).join(", ") || null],
        ["Видеокарта", card ? card.name : null, card ? [isNum(card.vram_gb) ? `${fmt.num(card.vram_gb, 0)} ГБ видеопамяти` : null,
          driver ? `драйвер ${driver}` : null].filter(Boolean).join(", ") || null : null],
      ];
      if (others.length) {
        rows.push(["Другие видеокарты", others.map((g) => g.name).join(", ")]);
      }
      rows.push(
        ["ОЗУ", isNum(facts.ram_gb) ? `${fmt.num(facts.ram_gb, 0)} ГБ` : null],
        ["Предел выделения", isNum(facts.commit_limit_gb) ? `${fmt.num(facts.commit_limit_gb, 1)} ГБ` : null,
          "ОЗУ и файлы подкачки вместе (commit в Windows)"],
        ["Файл подкачки", pageMode, pages.length ? pages.join("; ") : null],
        ["Диски", drives.length ? drives.join("; ") : null],
        ["Windows", os.name ? `${os.name}${os.version ? ` ${os.version}` : ""}` : null, os.build ? `сборка ${os.build}` : null],
      );
      const parts = [ui.kv(rows)];
      const advice = data.recommended;
      if (advice) {
        parts.push(ui.card({
          tile: true, title: `Рекомендуемый профиль: «${advice.name}»`, icon: "sparkles",
          actions: ui.button({ label: "Графика", icon: "sliders", size: "s", onClick: () => ctx.go("graphics") }),
        }, h("p", { class: "muted" }, advice.reason)));
      }
      factsBody.replaceChildren(...parts);
      factsShownAt = facts.read_at;
      const source = facts.source === "powershell" ? "PowerShell (Get-CimInstance)"
        : `реестр и счётчики Windows${facts.nvidia ? ", nvidia-smi" : ""}`;
      factsFoot.textContent = `Источник: ${source}. Прочитано в ${fmt.time(facts.read_at)}.`;
    }

    async function loadFacts(refresh = false) {
      try {
        paintFacts(await api.get("/api/hardware/facts", { refresh: refresh ? 1 : null }, { signal: ctx.signal }));
      } catch (err) {
        if (err && err.aborted) {
          return;
        }
        factsBody.replaceChildren(ui.banner({ kind: "bad", title: "Сведения не получены", text: err.message }));
      }
    }

    function paintSensors(sample) {
      if (!sensorNames) {
        return;
      }
      const why = (sample && sample.why) || {};
      const rows = sensorNames.map((s) => ({ ...s, why: sample ? (why[s.id] || null) : (s.why || "сбор данных ещё не начался") }));
      const key = rows.map((r) => `${r.id}:${r.why || ""}`).join("|");
      if (key === sensorsKey) {
        return;
      }
      sensorsKey = key;
      sensorsBody.replaceChildren(...rows.map((row) => ui.field({
        label: row.name,
        hint: row.why ? null : row.source,
        control: row.why ? ui.unavailable(row.why, { title: "Нет данных" }) : ui.badge("работает", "ok"),
      })));
    }

    // ------------------------------------------------------------ live

    function onSample(sample) {
      latest = sample;
      add(sample);
      paintGame(sample);
      paintCores(sample);
      paintGpuExtra(sample);
      paintSensors(sample);
      schedule();
    }

    async function loadHistory() {
      try {
        const data = await api.get("/api/hardware/history", { seconds: KEEP }, { signal: ctx.signal });
        const before = samples;
        samples = [];
        for (const sample of data.samples || []) {
          add(sample);
        }
        for (const sample of before) {
          add(sample);
        }
        if (Array.isArray(data.sensors)) {
          sensorNames = data.sensors.map(({ id, name, source, why }) => ({ id, name, source, why }));
          sensorsKey = "";
        }
        chartsBanner.replaceChildren(...(data.sampling ? [] : [ui.banner({
          kind: "warn", title: "Замеры не идут",
          text: "Модуль мониторинга не запущен в этом лаунчере: перезапустите лаунчер.",
        })]));
        if (data.latest) {
          onSample(data.latest);
        } else {
          paintSensors(null);
          paintGame(null);
          paintCores(null);
          paintGpuExtra(null);
          draw();
        }
      } catch (err) {
        if (err && err.aborted) {
          return;
        }
        chartsBanner.replaceChildren(ui.banner({ kind: "bad", title: "История замеров не получена", text: err.message }));
        if (!sensorNames) {
          sensorsBody.replaceChildren(ui.banner({ kind: "bad", title: "Датчики не получены", text: err.message }));
        }
        draw();
      }
    }

    ctx.on("sample", onSample);
    ctx.on("connection", ({ state }) => {
      if (state === "open") {
        loadHistory();
      }
    });
    // The facts are read on the backend's own thread: when they change it says so ("changed"), the shell asks for the
    // state again, and the card is painted from it.
    ctx.on("state", (next) => {
      const part = next && next.hardware;
      if (part && part.facts && part.facts.read_at !== factsShownAt) {
        paintFacts({ facts: part.facts, recommended: part.recommended });
      }
    });

    paintGame(null);
    draw();
    loadHistory();
    loadFacts();
    loadProcesses();
    loadWarnings();
    ctx.every(5000, () => loadProcesses());
    ctx.every(15000, () => loadWarnings());

    return () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      for (const item of cards) {
        item.chartEl.destroy();
      }
    };
  },
};
