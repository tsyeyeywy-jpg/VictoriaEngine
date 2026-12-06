// VICTORA Engine Launcher — page "Играть" (owner: HOME).
// The start of the game and what it is at: the hero with the one primary button (start, or stop while it runs), the
// console and PC profiles, the six stages of a start with the progress of the two shader stages, the live numbers of
// the run (the scene's FPS only: logos and menus are said to be what they are), the last measured run from the
// history, the picture the run makes, this PC, and the launcher's output. Everything shown comes from the backend
// (backend/runner.py and, through it, config.py and hardware.py); where there is no number the em dash says why.

const CONSOLE_NAMES = { "series-s": "Series S", "series-x": "Series X" };
const CONSOLES = [
  { value: "series-s", label: "Series S",
    hint: "Рендер 1280×720, вывод 1920×1080 через DLSS; нужно около 27 ГБ выделяемой памяти (ОЗУ плюс файл подкачки)" },
  { value: "series-x", label: "Series X",
    hint: "Вывод 2560×1440, намного тяжелее: около 34 ГБ выделяемой памяти; на ПК с 32 ГБ ОЗУ её не хватало" },
];
const SCALED_BY = {
  presenter: "рантайм (бикубический фильтр)", system: "Windows", dxgi: "Windows (DXGI)", nobody: "не нужно (1:1)",
};
const STAGE_WORDS = {
  done: "готово", active: "идёт", pending: "впереди", skipped: "не понадобился", failed: "ошибка",
  stopped: "остановлен",
};
const STAGE_MARKS = { done: "check", skipped: "minus", failed: "x", stopped: "stop" };
const DEFAULT_STAGES = [
  { id: "check", title: "Проверка" }, { id: "build", title: "Сборка" }, { id: "shaders", title: "Кэш шейдеров" },
  { id: "pipelines", title: "Сборка шейдеров" }, { id: "start", title: "Запуск" }, { id: "run", title: "Игра" },
];
const DEFAULT_CAUSES = {
  pipelines: "Сборка шейдеров", memory: "Память (подкачка)", submitting_thread: "Поток отправки (CPU)",
  card: "Видеокарта", title: "Сама игра",
};
const MENUS = "Заставки и меню (не FPS игры)";
const LOG_KEPT = 2000;
const CHART_SPAN = 120;
const BANNER_KINDS = { ok: "ok", warn: "warn", bad: "bad", info: "info" };

function known(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function obj(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/** The first number found at one of the dotted paths: pick(sample, "cpu_percent", "cpu.percent"). */
function pick(source, ...paths) {
  for (const path of paths) {
    let value = source;
    for (const part of path.split(".")) {
      value = value && typeof value === "object" ? value[part] : undefined;
    }
    if (known(value)) {
      return value;
    }
  }
  return null;
}

/** NVIDIA's own number of a driver from Windows' ("32.0.16.1074" is 610.74), as core.nvidia_driver says it. */
function nvidiaDriver(version) {
  const text = String(version || "");
  const parts = text.split(".");
  if (parts.length === 4) {
    const digits = parts.slice(-2).join("");
    if (/^\d{5,}$/.test(digits)) {
      return `${digits.slice(-5, -2)}.${digits.slice(-2)}`;
    }
  }
  return text || null;
}

/** The card a start uses, by name: NVIDIA's first (core.main_card). */
function mainCard(facts) {
  const cards = (obj(facts).gpus || []).filter((card) => card && typeof card.name === "string");
  const nvidia = cards.filter((card) => /nvidia|geforce/i.test(card.name));
  return (nvidia[0] || cards[0]) || null;
}

/** What makes the picture, in the launcher's one set of words (fmt.upscaler); null when nothing is known. */
function upscalerName(fmt, id) {
  return id ? fmt.upscaler(id) : null;
}

/** "Series S · DLSS «Качество» 1280×720 → 1920×1080 · до 30 кадров/с · без трассировки лучей" from config.describe. */
function summaryText(fmt, d) {
  if (!d) {
    return null;
  }
  const parts = [CONSOLE_NAMES[d.console] || d.console || fmt.DASH];
  const sizes = Array.isArray(d.render) && Array.isArray(d.output)
    ? `${fmt.resolution(d.render)} → ${fmt.resolution(d.output)}`
    : (Array.isArray(d.output) ? fmt.resolution(d.output) : "");
  const up = upscalerName(fmt, d.upscaler);
  parts.push([up ? up.charAt(0).toUpperCase() + up.slice(1) : null, sizes].filter(Boolean).join(" ") || fmt.DASH);
  if (d.dynamic_resolution) {
    parts.push("динамическое разрешение");
  }
  parts.push(Number(d.fps_cap) > 0 ? `до ${d.fps_cap} кадров/с` : "без ограничения кадров");
  parts.push(d.ray_tracing ? "с трассировкой лучей" : "без трассировки лучей");
  if (d.fullscreen === true) {
    parts.push("во весь экран");
  }
  return parts.join(" · ");
}

/**
 * The console and PC profiles as the graphics module (backend/config.py) has them: the profiles from
 * GET /api/config/schema, the chosen ones, the recommended profile and the Series X warning from GET /api/config/state
 * (state.config is the fallback while that one loads).
 */
function configModel(schema, cfg, stateConfig, facts, hardwareRec) {
  const profiles = (Array.isArray(obj(schema).profiles) ? schema.profiles : [])
    .filter((p) => p && typeof p.id === "string")
    .map((p) => ({ id: p.id, name: String(p.name || p.id), hint: p.description || "", card: p.card || null }));
  const c = obj(cfg);
  const s = obj(stateConfig);
  const describe = obj(c.describe && Object.keys(c.describe).length ? c.describe : s.describe);
  const profileId = c.profile ?? s.profile ?? describe.profile_id ?? null;
  const consoleId = obj(c.options).console ?? describe.console ?? null;
  // The recommendation is the hardware module's (hardware.recommend: state.hardware.recommended, with its reason);
  // the graphics module's profile made for this card stands in while the PC's facts are not read yet.
  const rec = obj(hardwareRec);
  let recommended = null;
  let recommendedWhy = "";
  if (typeof rec.profile === "string" && profiles.some((p) => p.id === rec.profile)) {
    recommended = rec.profile;
    recommendedWhy = typeof rec.reason === "string" ? rec.reason : "";
  } else if (typeof c.recommended === "string") {
    recommended = c.recommended;
    recommendedWhy = "Сделан для этой видеокарты.";
  } else {
    const card = mainCard(facts);
    const made = card ? profiles.find((p) => p.card && card.name.toLowerCase().includes(p.card.toLowerCase())) : null;
    recommended = made ? made.id : null;
    recommendedWhy = made ? "Сделан для этой видеокарты." : "";
  }
  const consoleInfo = obj(obj(c.availability).console);
  return {
    profiles,
    profileId: profileId === null ? null : String(profileId),
    profileName: c.profile_name || s.profile_name || describe.profile_name || null,
    consoleId,
    recommended,
    recommendedWhy,
    seriesXWarning: typeof consoleInfo.series_x_warning === "string" ? consoleInfo.series_x_warning : null,
  };
}

export default {
  id: "home",
  title: "Играть",
  icon: "play",
  order: 10,
  mount(el, ctx) {
    const { ui, fmt, api } = ctx;
    const { h } = ui;
    const model = {
      state: ctx.state() || {},
      run: null,
      status: null,
      preflight: null,
      preflightError: null,
      history: null,
      historyError: null,
      sample: null,
      lines: [],
      logSeq: 0,
      dismissed: null,
      points: [],
      lastEnded: null,
      schema: null,
      cfg: null,
      cfgError: null,
    };
    /** What a start runs, in one line: config's own summary lines when it gives them, else the short form. */
    const describeLine = (d) => (Array.isArray(d && d.summary) && d.summary.length
      ? [...d.summary, ...(d.ray_tracing ? [] : ["без трассировки лучей"])].join(" · ")
      : summaryText(fmt, d));
    const runnerSlice = () => obj(model.state.runner);
    const runnerLoaded = () => {
      const modules = obj(obj(model.state.app).modules);
      return modules.runner === undefined ? Object.keys(runnerSlice()).length > 0 : modules.runner === "ok";
    };
    const canRun = () => obj(model.state.app).can_run !== false;
    const busy = () => Boolean(model.run && model.run.busy);
    model.run = runnerSlice().run || null;
    model.status = runnerSlice().status || null;
    model.lastEnded = model.run && model.run.ended_at;

    // ---------------------------------------------------------------- hero

    const art = h("img", { class: "home-hero__art", src: "/img/banner.svg", alt: "", decoding: "async" });
    const summaryEl = h("p", { class: "home-hero__summary" });
    const playBtn = ui.button({ label: "ЗАПУСТИТЬ ИГРУ", icon: "play", kind: "primary", size: "xl",
      class: "home-hero__play", onClick: () => play(false) });
    const stopBtn = ui.button({ label: "ОСТАНОВИТЬ", icon: "stop", kind: "danger-solid", size: "xl",
      class: "home-hero__play", onClick: () => stop() });
    stopBtn.hidden = true;
    const consoleSelect = ui.select({ options: CONSOLES, ariaLabel: "Профиль консоли", placeholder: "Не выбран",
      onChange: (value) => choose({ console: value }) });
    const profileSelect = ui.select({ options: [], ariaLabel: "Профиль ПК", placeholder: "Нет профилей",
      onChange: (value) => choose({ profile: value }) });
    const pickerNote = h("p", { class: "home-hero__note", hidden: true });
    const prepareBtn = ui.button({ label: "Подготовить шейдеры", icon: "layers", kind: "secondary",
      title: "Перевести шейдеры и собрать конвейеры заранее, не запуская игру", onClick: () => play(true) });
    const goodBtn = ui.button({ label: "Последний рабочий профиль", icon: "history", kind: "ghost",
      onClick: () => restoreGood() });
    goodBtn.hidden = true;
    const graphicsBtn = ui.button({ label: "Настройки графики", icon: "sliders", kind: "ghost",
      onClick: () => ctx.go("graphics") });

    const picker = (label, control) => {
      const id = ui.uid("home-pick");
      control.setAttribute("aria-labelledby", id);
      control.removeAttribute("aria-label");
      return h("div", { class: "home-pick" }, h("span", { class: "home-pick__label", id }, label), control);
    };

    const hero = h("section", { class: "home-hero", "aria-labelledby": "home-title" },
      art,
      h("div", { class: "home-hero__scrim", "aria-hidden": "true" }),
      h("div", { class: "home-hero__content" },
        h("img", { class: "home-hero__wordmark", src: "/img/wordmark.svg", alt: "VICTORA", decoding: "async" }),
        h("p", { class: "home-hero__eyebrow" }, "Grand Theft Auto VI · Xbox Series S/X"),
        h("h1", { class: "home-hero__title", id: "home-title" }, "Запуск вашей копии игры"),
        summaryEl,
        h("p", { class: "home-hero__note home-hero__unofficial" },
          "Неофициальный проект: VICTORA не связан с издателем игры и не одобрен им."),
        h("div", { class: "home-hero__actions" },
          h("div", { class: "home-hero__primary" }, playBtn, stopBtn),
          h("div", { class: "home-hero__pickers" },
            picker("Профиль консоли", consoleSelect),
            picker("Профиль ПК", profileSelect))),
        pickerNote,
        h("div", { class: "home-hero__secondary" }, prepareBtn, goodBtn, graphicsBtn)));

    function applyArt() {
      const look = obj(model.state.appearance);
      const url = look.background === "image" && typeof look.background_url === "string"
        && /^\/[A-Za-z0-9/_.?=&%-]*$/.test(look.background_url) ? look.background_url : "/img/banner.svg";
      if (art.getAttribute("src") !== url) {
        art.src = url;
      }
      hero.classList.toggle("home-hero--photo", url !== "/img/banner.svg");
    }
    art.addEventListener("error", () => {
      if (art.getAttribute("src") !== "/img/banner.svg") {
        art.src = "/img/banner.svg";
        hero.classList.remove("home-hero--photo");
      }
    });

    // ---------------------------------------------------------------- banners above the stages

    const bannerSlot = h("div", { class: "home-banners" });

    // ---------------------------------------------------------------- the stages

    const stageList = h("ol", { class: "home-stages", "aria-label": "Этапы запуска" });
    const bar = ui.progress({ size: "l" });
    const metaRow = h("div", { class: "home-run-meta" });
    const verdictSlot = h("div", { class: "home-verdict" });
    const stagesCard = ui.card({ title: "Запуск", icon: "activity", class: "home-run" },
      stageList, bar, metaRow, verdictSlot);

    // ---------------------------------------------------------------- live numbers

    const live = {
      fps: ui.stat({ label: "FPS сцены сейчас", unit: "кадр/с", size: "xl", tone: "gradient", icon: "gauge",
        why: "Игра не запущена" }),
      frame: ui.stat({ label: "Кадр", unit: "мс", icon: "clock", why: "Нет данных" }),
      draws: ui.stat({ label: "Вызовов отрисовки", icon: "layers", why: "Нет данных" }),
      thread: ui.stat({ label: "Поток отправки (CPU)", unit: "мс", icon: "cpu", why: "Нет данных" }),
      card: ui.stat({ label: "Загрузка видеокарты", unit: "%", icon: "gpu", why: "Нет данных" }),
      queued: ui.stat({ label: "Шейдеров в очереди", icon: "layers", why: "Нет данных" }),
      commit: ui.stat({ label: "Свободно для выделения", icon: "memory", why: "Нет данных" }),
      ram: ui.stat({ label: "Свободно ОЗУ", icon: "memory", why: "Нет данных" }),
      vram: ui.stat({ label: "Видеопамять", icon: "gpu", why: "Нет данных" }),
    };
    const fpsChart = ui.chart({ height: "11rem", unit: "кадр/с", xSpan: CHART_SPAN, yMin: 0, legend: false,
      label: "FPS сцены за последние две минуты", emptyText: "Кадров сцены пока нет",
      series: [{ name: "FPS сцены", color: "accent", points: [] }] });
    const liveNote = h("p", { class: "home-live__note" });
    const liveSection = ui.section({ title: "Сейчас в игре", description: "Цифры самой игры, раз в секунду из её "
      + "файла состояния. FPS — только игровой сцены: заставки и меню рисуются отдельно и FPS игры не показывают. "
      + "Выделяемая память — ОЗУ плюс файл подкачки (в Windows это commit).",
    class: "home-live" },
    ui.card({},
      h("div", { class: "home-live__top" }, live.fps, h("div", { class: "home-live__chart" }, fpsChart)),
      liveNote,
      ui.grid({ min: "12rem" }, live.frame, live.thread, live.card, live.draws, live.queued, live.commit, live.ram,
        live.vram)));
    liveSection.hidden = true;

    // ---------------------------------------------------------------- last measured run

    const lastBody = h("div", { class: "home-last" }, ui.skeleton({ lines: 4 }));
    const lastSection = ui.section({ title: "Последний замер",
      description: "Кадры игровой сцены последнего запуска, который до неё дошёл: заставки и меню не считаются." },
    ui.card({}, lastBody));

    // ---------------------------------------------------------------- picture

    const pictureBody = h("div", { class: "home-picture" });
    const pictureCard = ui.card({ title: "Картинка", icon: "monitor" }, pictureBody);

    // ---------------------------------------------------------------- this PC

    const pcBody = h("div", { class: "home-pc" }, ui.skeleton({ lines: 4 }));
    const pcCard = ui.card({ title: "Этот ПК", icon: "cpu", actions: ui.iconButton({ icon: "activity",
      label: "Открыть мониторинг", onClick: () => ctx.go("monitor") }) }, pcBody);

    // ---------------------------------------------------------------- the output

    const logBox = ui.logView({ max: LOG_KEPT, label: "Журнал запуска",
      empty: "Здесь появится вывод скрипта запуска." });
    const toEndBtn = ui.button({ label: "К концу", icon: "arrow-down", kind: "ghost", size: "s",
      onClick: () => {
        logBox.scrollTop = logBox.scrollHeight;
      } });
    const copyBtn = ui.button({ label: "Копировать", icon: "copy", kind: "ghost", size: "s", onClick: copyLog });
    const openLogBtn = ui.button({ label: "Журнал игры", icon: "file-text", kind: "ghost", size: "s",
      title: "Открыть журнал этого запуска в текстовом редакторе",
      onClick: () => api.post("/api/runner/open-log", {}).then((answer) => {
        if (answer && answer.preview) {
          ctx.toast(`Режим просмотра: открылся бы ${answer.would_open}`, "info");
        }
      }) });
    openLogBtn.hidden = true;
    const logCard = ui.card({ title: "Журнал запуска", icon: "terminal", class: "home-log",
      actions: h("div", { class: "row home-log__actions" }, openLogBtn, copyBtn, toEndBtn) }, logBox);
    logBox.addEventListener("scroll", () => {
      const atEnd = logBox.scrollHeight - logBox.scrollTop - logBox.clientHeight < 24;
      toEndBtn.setDisabled(atEnd);
    });

    el.append(
      hero,
      bannerSlot,
      stagesCard,
      h("div", { class: "home-grid" },
        h("div", { class: "home-grid__main" }, liveSection, lastSection, logCard),
        h("div", { class: "home-grid__side" }, pictureCard, pcCard)),
    );

    // ---------------------------------------------------------------- actions

    async function play(prepareOnly) {
      if (!prepareOnly && busy()) {
        return stop();
      }
      if (prepareOnly) {
        const ok = await ctx.confirm({
          title: "Подготовить шейдеры?",
          text: "Скрипт запуска переведёт шейдеры и соберёт конвейеры, с которыми рисовали прошлые запуски, и "
            + "остановится, не запуская игру. В первый раз это несколько минут, потом — секунды.",
          confirmLabel: "Подготовить", icon: "layers",
        });
        if (!ok) {
          return undefined;
        }
      }
      const answer = await api.post("/api/runner/play", { prepare_only: prepareOnly });
      if (answer && answer.preview) {
        showPreview(answer, prepareOnly);
        return undefined;
      }
      if (answer && answer.run) {
        model.status = null;
        model.points = [];
        model.dismissed = null;
        applyRun(answer.run);
      }
      return undefined;
    }

    function showPreview(answer, prepareOnly) {
      const words = (answer.would_run || []).map((word) => (/\s/.test(word) ? `"${word}"` : word)).join(" ");
      ui.modal({
        title: prepareOnly ? "Подготовка не запускалась" : "Игра не запускалась",
        icon: "info",
        body: [
          h("p", {}, "Лаунчер открыт в режиме просмотра (--no-run): ничего не запускается. Вот команда, которую он "
            + "выполнил бы:"),
          // The dialog lives outside .page-home, so the page's CSS does not reach it: tokens through the CSSOM.
          h("pre", { class: "mono selectable", style: {
            whiteSpace: "pre-wrap", overflowWrap: "anywhere", padding: "var(--s-3) var(--s-4)",
            border: "1px solid var(--line)", borderRadius: "var(--r-s)", background: "var(--well)",
            fontSize: "var(--text-s)",
          } }, words),
          answer.describe ? h("p", { class: "muted" }, describeLine(answer.describe)) : null,
        ],
        actions: [{ label: "Закрыть", kind: "primary", value: true, autofocus: true }],
        size: "l",
      }).open();
    }

    async function stop() {
      const run = model.run;
      if (!run || !run.busy) {
        return;
      }
      const prepare = run.kind === "prepare";
      const inGame = run.stage === "run";
      const grace = Math.round(runnerSlice().stop_grace_s || 20);
      const ok = await ctx.confirm({
        title: prepare ? "Остановить подготовку шейдеров?" : "Остановить игру?",
        text: prepare
          ? "Процесс подготовки будет завершён сразу. Следующий запуск доделает подготовку сам."
          : inGame
            ? `Лаунчер попросит окно игры закрыться, как его собственная кнопка закрытия: игра сохранит кэш `
              + `конвейеров и выйдет. Если через ${grace} с она всё ещё открыта, процесс будет завершён `
              + "принудительно, и часть собранных за сессию шейдеров может не сохраниться."
            : "Игра ещё не открылась: скрипт запуска будет остановлен сразу.",
        danger: true,
        confirmLabel: "Остановить",
        icon: "stop",
      });
      if (!ok) {
        return;
      }
      const answer = await api.post("/api/runner/stop", {});
      if (answer && answer.run) {
        applyRun(answer.run);
      }
    }

    async function postConfig(attempts) {
      let lastErr = null;
      for (const [path, body] of attempts) {
        try {
          return await api.post(path, body);
        } catch (err) {
          if (err && (err.status === 404 || err.status === 405)) {
            lastErr = err;
            continue;
          }
          throw err;
        }
      }
      throw new Error(lastErr && lastErr.status === 404
        ? "Раздел «Графика» пока не принимает этот выбор здесь: откройте его и выберите там."
        : (lastErr ? lastErr.message : "Не удалось сохранить выбор."));
    }

    async function choose(change) {
      let answer;
      if ("console" in change) {
        answer = await postConfig([["/api/config/option", { id: "console", value: change.console }]]);
      } else {
        answer = await postConfig([["/api/config/profile", { id: change.profile }]]);
      }
      if (answer && typeof answer === "object" && answer.options) {
        model.cfg = answer;
      }
      await loadPreflight();
    }

    async function restoreGood() {
      const good = runnerSlice().last_good;
      if (!good) {
        return;
      }
      const when = good.when ? fmt.date(good.when) : (good.when_text || fmt.DASH);
      const ok = await ctx.confirm({
        title: "Вернуть последний рабочий профиль?",
        text: `Настройки запуска от ${when}${good.profile_name ? ` (профиль «${good.profile_name}»)` : ""}, который `
          + `дошёл до игры${good.note ? `: ${good.note}` : ""}. Текущие настройки графики будут заменены.`,
        confirmLabel: "Вернуть", icon: "history",
      });
      if (!ok) {
        return;
      }
      const answer = await api.post("/api/runner/restore-last-good", {});
      if (answer && answer.restored) {
        const skipped = Array.isArray(answer.skipped) ? answer.skipped : [];
        ctx.toast(skipped.length ? `Настройки возвращены, кроме: ${skipped.join(" ")}`
          : "Настройки последнего рабочего запуска возвращены.", skipped.length ? "warn" : "ok",
        { timeout: skipped.length ? 12000 : 5000 });
        await ctx.refresh();
        await Promise.all([loadPreflight(), loadConfig()]);
      } else if (answer) {
        ctx.toast(answer.message || "Профиль не вернулся автоматически.", "warn", { timeout: 9000 });
      }
    }

    async function copyLog() {
      const text = model.lines.join("\n");
      if (!text) {
        ctx.toast("Журнал пуст.", "info");
        return;
      }
      try {
        await navigator.clipboard.writeText(text);
      } catch (_err) {
        const area = h("textarea", { class: "visually-hidden", "aria-hidden": "true" });
        area.value = text;
        document.body.append(area);
        area.select();
        const done = document.execCommand("copy");
        area.remove();
        if (!done) {
          throw new Error("Буфер обмена недоступен: выделите текст журнала и нажмите Ctrl+C.");
        }
      }
      ctx.toast(`Скопировано: ${fmt.count(model.lines.length, "строка", "строки", "строк")}.`, "ok");
    }

    // ---------------------------------------------------------------- rendering

    function renderHero() {
      const run = model.run;
      const isBusy = busy();
      const runnerOk = runnerLoaded();
      playBtn.hidden = isBusy;
      stopBtn.hidden = !isBusy;
      const slice = runnerSlice();
      let playWhy = "";
      if (!runnerOk) {
        playWhy = "Раздел запуска не загрузился.";
      } else if (slice.other_game) {
        playWhy = "Игра уже запущена не из этого окна.";
      } else if (slice.game_dir_set === false) {
        playWhy = "Папка игры не выбрана.";
      } else if (slice.game_exe_present === false) {
        playWhy = "В папке игры нет game_scarlett_master.exe.";
      }
      playBtn.setDisabled(Boolean(playWhy));
      playBtn.title = playWhy || (canRun() ? "Запустить игру с выбранными профилями"
        : "Режим просмотра: покажет команду, ничего не запуская");
      prepareBtn.setDisabled(Boolean(playWhy) || isBusy);
      if (isBusy) {
        const stopping = run.stop;
        let label = run.kind === "prepare" ? "ОСТАНОВИТЬ ПОДГОТОВКУ" : "ОСТАНОВИТЬ";
        if (stopping) {
          const grace = Number(stopping.grace_s) || 0;
          const left = grace > 0 ? Math.max(0, Math.ceil(grace - (Date.now() / 1000 - stopping.requested_at))) : 0;
          label = stopping.phase === "forcing" ? "ЗАВЕРШЕНИЕ…" : (left > 0 ? `ЗАКРЫТИЕ… ${left} с` : "ОСТАНОВКА…");
        }
        stopBtn.setLabel(label);
        stopBtn.setDisabled(Boolean(stopping));
      }
      const lock = isBusy || !runnerOk;
      consoleSelect.setDisabled(lock);
      profileSelect.setDisabled(lock || !profileSelect.dataset.ready);
      const good = slice.last_good;
      goodBtn.hidden = !good;
      goodBtn.setDisabled(isBusy);
      if (good) {
        goodBtn.title = `${good.when ? fmt.date(good.when) : (good.when_text || "")}`
          + `${good.profile_name ? ` · ${good.profile_name}` : ""}${good.note ? ` · ${good.note}` : ""}`;
      }
      const d = isBusy && run && run.describe ? run.describe : (model.preflight && model.preflight.describe);
      const words = describeLine(d);
      ui.clear(summaryEl);
      ui.append(summaryEl,
        isBusy && run && run.describe ? h("span", { class: "home-hero__now" }, "Сейчас: ") : null,
        words || (model.preflightError ? `Не удалось узнать настройки: ${model.preflightError}`
          : (model.preflight && model.preflight.describe_error) || "Настройки запуска загружаются…"));
      summaryEl.classList.toggle("is-muted", !words);
    }

    function renderPickers() {
      const facts = model.preflight && model.preflight.facts;
      const cm = configModel(model.schema, model.cfg, model.state.config, facts,
        obj(model.state.hardware).recommended);
      consoleSelect.setOptions(CONSOLES.map((item) => ({
        ...item,
        hint: item.value === "series-x" && cm.seriesXWarning ? `${item.hint}. ${cm.seriesXWarning}` : item.hint,
      })));
      consoleSelect.setValue(cm.consoleId);
      if (cm.profiles.length) {
        profileSelect.setOptions(cm.profiles.map((p) => ({
          value: p.id,
          label: p.id === cm.recommended ? `${p.name} · рекомендуется` : p.name,
          hint: [p.id === cm.recommended ? cm.recommendedWhy : "", p.hint].filter(Boolean).join(" "),
        })));
        profileSelect.setValue(cm.profileId);
        profileSelect.dataset.ready = "1";
        pickerNote.hidden = true;
      } else {
        profileSelect.setOptions(cm.profileId ? [{ value: cm.profileId, label: cm.profileName || cm.profileId }] : []);
        profileSelect.setValue(cm.profileId);
        delete profileSelect.dataset.ready;
        pickerNote.hidden = false;
        pickerNote.textContent = model.cfgError
          ? `Профили не загрузились: ${model.cfgError}`
          : "Список профилей загружается из раздела «Графика»…";
      }
      renderHero();
    }

    function renderBanners() {
      const items = [];
      const slice = runnerSlice();
      if (!runnerLoaded()) {
        items.push(ui.banner({ kind: "bad", title: "Запуск недоступен",
          text: "Часть лаунчера, которая запускает игру (runner), не загрузилась: причина в красной плашке выше." }));
      }
      if (slice.other_game) {
        const other = slice.other_game;
        items.push(ui.banner({ kind: "warn", title: "Игра уже запущена не из этого окна лаунчера",
          text: `Процесс ${other.pid}, стадия «${other.phase || fmt.DASH}», работает `
            + `${fmt.durationMs(other.uptime_ms)}. Новый запуск возможен, когда она закроется. Остановить её `
            + "отсюда нельзя: закройте её окно." }));
      }
      if (runnerLoaded() && slice.game_dir_set === false) {
        items.push(ui.banner({ kind: "warn", title: "Папка игры не выбрана",
          text: "Укажите папку, где лежит game_scarlett_master.exe вашей копии игры. Лаунчер игру не скачивает.",
          actions: ui.button({ label: "Настройки", icon: "settings", size: "s", onClick: () => ctx.go("settings") }) }));
      } else if (runnerLoaded() && slice.game_exe_present === false) {
        items.push(ui.banner({ kind: "warn", title: "В папке игры нет game_scarlett_master.exe",
          text: "Выберите папку, где лежит исполняемый файл вашей копии игры.",
          actions: ui.button({ label: "Настройки", icon: "settings", size: "s", onClick: () => ctx.go("settings") }) }));
      }
      const pre = model.preflight;
      if (pre && !busy()) {
        for (const warning of pre.warnings || []) {
          items.push(ui.banner({ kind: "warn", text: warning.text }));
        }
      }
      if (model.preflightError) {
        items.push(ui.banner({ kind: "bad", title: "Не удалось проверить готовность к запуску",
          text: model.preflightError }));
      }
      bannerSlot.replaceChildren(...items);
    }

    function stageItem(stage, index) {
      const state = stage.state || "pending";
      const markIcon = STAGE_MARKS[state];
      return h("li", { class: "home-stage", "data-state": state, "aria-current": state === "active" ? "step" : null },
        h("span", { class: "home-stage__mark", "aria-hidden": "true" },
          markIcon ? ctx.icon(markIcon) : h("span", { class: "home-stage__index" }, String(index + 1))),
        h("span", { class: "home-stage__text" },
          h("span", { class: "home-stage__title" }, stage.title),
          h("span", { class: "home-stage__state" }, STAGE_WORDS[state] || state)));
    }

    function renderStages() {
      const run = model.run;
      const stages = run && Array.isArray(run.stages) ? run.stages
        : (runnerSlice().stages || DEFAULT_STAGES).map((s) => ({ ...s, state: "pending" }));
      stageList.replaceChildren(...stages.map(stageItem));
      // the bar
      if (!run) {
        bar.set({ label: "Готово к запуску", value: 0, text: "", tone: "quiet" });
      } else if (run.busy) {
        const p = run.progress;
        if (run.stop) {
          bar.set({ label: run.stop.phase === "forcing" ? "Процесс завершается" : "Окно игры закрывается",
            value: null, done: null, total: null, text: "", tone: "warn" });
        } else if (p && known(p.total) && p.total > 0) {
          const left = known(p.left_s) && p.done < p.total ? `, осталось ≈ ${fmt.duration(p.left_s)}` : "";
          bar.set({ label: `${run.stage_title || ""}: ${fmt.int(p.done)} из ${fmt.int(p.total)}`, value: null,
            done: p.done, total: p.total, text: `${fmt.num(p.percent, 0)} %${left}`, tone: null });
        } else if (p && known(p.done)) {
          bar.set({ label: `${run.stage_title || ""}: ${fmt.count(p.done, "шейдер", "шейдера", "шейдеров")} в кэше`,
            value: null, done: null, total: null, text: "", tone: null });
        } else if (run.stage === "run") {
          bar.set({ label: "Игра запущена", value: 1, done: null, total: null, tone: "ok",
            text: model.status ? `работает ${fmt.durationMs(model.status.uptime_ms)}` : "" });
        } else {
          bar.set({ label: run.stage_note || "Скрипт запуска работает…", value: null, done: null, total: null,
            text: "", tone: null });
        }
      } else {
        const tone = run.tone === "bad" ? "bad" : (run.fine ? "ok" : "quiet");
        bar.set({ label: run.kind === "prepare" ? "Подготовка завершена" : "Запуск завершён", value: 1, done: null,
          total: null, text: run.ended_at ? fmt.time(run.ended_at, false) : "", tone });
      }
      // the line under it
      const meta = [];
      if (run) {
        meta.push(h("span", {}, ctx.icon("clock"), run.busy ? `идёт ${fmt.clock(run.elapsed_s + clockDrift(run))}`
          : `шёл ${fmt.duration(run.elapsed_s)}`));
        if (run.kind === "prepare") {
          meta.push(ui.chip({ label: "только подготовка", icon: "layers" }));
        }
        if (run.profile && run.profile.name) {
          meta.push(h("span", {}, ctx.icon("sliders"), run.profile.name));
        }
        if (run.pid) {
          meta.push(h("span", { class: "mono" }, `PID ${run.pid}`));
        }
        if (run.picture && run.picture.cushion_mb && run.picture.cushion_mb !== "0") {
          meta.push(h("span", { title: "Выделенная память (ОЗУ плюс файл подкачки), занятая скриптом заранее и "
            + "отдаваемая игре по мере надобности" },
            ctx.icon("memory"), `запас выделенной памяти ${fmt.mb(Number(run.picture.cushion_mb))}`));
        }
      } else {
        meta.push(h("span", { class: "muted" }, "В этой сессии лаунчера запусков ещё не было."));
      }
      metaRow.replaceChildren(...meta);
      // the verdict
      verdictSlot.replaceChildren();
      if (run && !run.busy && run.verdict_text && model.dismissed !== run.started_at) {
        const extra = [];
        if (run.error_line) {
          extra.push(h("p", { class: "mono selectable home-verdict__line" }, run.error_line));
        }
        if (run.memory_report) {
          extra.push(h("pre", { class: "mono selectable home-verdict__report" }, run.memory_report));
        }
        verdictSlot.append(ui.banner({
          kind: BANNER_KINDS[run.tone] || "info",
          title: run.kind === "prepare" ? "Подготовка шейдеров" : "Итог запуска",
          text: [h("p", {}, run.verdict_text), ...extra],
          onClose: () => {
            model.dismissed = run.started_at;
          },
        }));
      }
      openLogBtn.hidden = !((run && run.log_path) || (model.history && model.history.runs
        && model.history.runs[0] && model.history.runs[0].log_path));
    }

    let receivedAt = Date.now();
    function clockDrift(run) {
      return run && run.busy ? Math.max(0, (Date.now() - receivedAt) / 1000) : 0;
    }

    function setStat(stat, value, extra = {}) {
      stat.set({ value, ...extra });
    }

    function renderLive() {
      const run = model.run;
      const status = model.status;
      const show = Boolean(run && run.busy && run.kind === "play" && (run.stage === "run" || status));
      liveSection.hidden = !show;
      if (!show) {
        return;
      }
      if (!status) {
        for (const stat of Object.values(live)) {
          stat.set({ value: null, why: "Ждём первый файл состояния игры" });
        }
        liveNote.textContent = "Игра запускается: цифры появятся, когда она напишет свой файл состояния.";
        return;
      }
      const view = obj(status.view);
      const now = obj(status.now);
      const memory = obj(status.memory);
      const pipelines = obj(status.pipelines);
      const scene = obj(status.scene);
      if (!view.first_frame) {
        setStat(live.fps, null, { why: `Первого кадра ещё нет (стадия «${status.phase || fmt.DASH}»)` });
      } else if (view.frame_stale_s) {
        setStat(live.fps, null, { why: `Нового кадра нет уже ${fmt.num(view.frame_stale_s, 1)} с`, tone: "gradient" });
      } else if (view.scene) {
        setStat(live.fps, fmt.fps(view.scene_fps), {
          hint: known(scene.fps_average) ? `в среднем за сцену ${fmt.fps(scene.fps_average)}, худшие 1\u00a0% `
            + `${fmt.fps(scene.fps_1_percent_low)}` : "сцена только началась",
        });
      } else {
        setStat(live.fps, null, { why: MENUS });
      }
      setStat(live.frame, known(now.frame_ms) ? fmt.num(now.frame_ms, now.frame_ms < 10 ? 1 : 0) : null,
        { why: "Нет данных", hint: view.scene ? "игровая сцена" : "заставки и меню" });
      setStat(live.thread, known(now.submitting_thread_ms) ? fmt.num(now.submitting_thread_ms, 1) : null,
        { why: "Нет данных", hint: "время одного потока ЦП на кадр" });
      setStat(live.card, known(now.card_busy_percent) ? fmt.num(now.card_busy_percent, 0) : null, { why: "Нет данных" });
      setStat(live.draws, known(now.draws) ? fmt.int(now.draws) : null, { why: "Нет данных" });
      setStat(live.queued, known(pipelines.queued) ? fmt.int(pipelines.queued) : null, {
        why: "Нет данных",
        hint: known(pipelines.made) ? `собрано ${fmt.int(pipelines.made)}` : "",
        tone: known(pipelines.queued) && pipelines.queued > 0 ? "warn" : null,
      });
      const commitLeft = memory.commit_left_mb;
      setStat(live.commit, known(commitLeft) ? fmt.gb(commitLeft, 1).replace(/\s?ГБ$/, "") : null, {
        unit: "ГБ", why: "Нет данных",
        hint: known(memory.commit_cushion_mb) && memory.commit_cushion_mb > 0
          ? `+ запас ${fmt.gb(memory.commit_cushion_mb, 1)}` : "",
        tone: known(commitLeft) && commitLeft < 1536 ? "bad" : (known(commitLeft) && commitLeft < 4096 ? "warn" : null),
      });
      setStat(live.ram, known(memory.physical_free_mb) ? fmt.gb(memory.physical_free_mb, 1).replace(/\s?ГБ$/, "") : null, {
        unit: "ГБ", why: "Нет данных",
        hint: known(memory.working_set_mb) ? `игра держит ${fmt.gb(memory.working_set_mb, 1)}` : "",
        tone: known(memory.physical_free_mb) && memory.physical_free_mb < 2048 ? "warn" : null,
      });
      const vramUsed = memory.card_used_mb;
      const vramBudget = memory.card_budget_mb;
      setStat(live.vram, known(vramUsed) ? fmt.gb(vramUsed, 1).replace(/\s?ГБ$/, "") : null, {
        unit: known(vramBudget) ? `из ${fmt.gb(vramBudget, 1)}` : "ГБ", why: "Нет данных",
        tone: known(vramUsed) && known(vramBudget) && vramUsed > vramBudget * 0.95 ? "warn" : null,
      });
      const longFrames = obj(obj(status.long_frames).by_cause);
      const counted = Object.entries(longFrames).filter(([, n]) => known(n) && n > 0);
      const causes = runnerSlice().causes || DEFAULT_CAUSES;
      liveNote.textContent = `Работает ${fmt.durationMs(status.uptime_ms)}, стадия «${status.phase || fmt.DASH}».`
        + (counted.length ? ` Долгие кадры: ${counted.map(([k, n]) => {
          const name = String(causes[k] || k);
          return `${name.charAt(0).toLowerCase()}${name.slice(1)} — ${fmt.int(n)}`;
        }).join(", ")}.` : "");
    }

    function pushPoint(status) {
      const view = obj(status.view);
      const t = Date.now() / 1000;
      model.points.push([t, view.scene && known(view.scene_fps) && !view.frame_stale_s ? view.scene_fps : null]);
      while (model.points.length && model.points[0][0] < t - CHART_SPAN - 5) {
        model.points.shift();
      }
      fpsChart.update({ series: [{ name: "FPS сцены", color: "accent", points: model.points.slice() }] });
    }

    function renderPicture() {
      const run = model.run;
      const status = model.status;
      const last = model.history && model.history.runs ? model.history.runs.find((r) => r.picture) : null;
      let picture = null;
      let source = "";
      if (run && run.busy && status && status.picture) {
        picture = status.picture;
        source = "Сейчас, по данным игры";
      } else if (last) {
        picture = last.picture;
        source = `Последний запуск, ${fmt.date(last.when)}`;
      }
      const mark = run && run.picture ? run.picture : null;
      const describe = model.preflight && model.preflight.describe;
      pictureBody.replaceChildren();
      if (picture) {
        const scaled = picture.scaled_by;
        const rows = [
          ["Окно", fmt.resolution(picture.window)],
          ["Вывод", fmt.resolution(picture.output)],
          ["Рендер", fmt.resolution(picture.render),
            known(picture.render_scale) ? `масштаб ${fmt.num(picture.render_scale, 3, { trim: true })}` : null],
          ["Масштабирование", upscalerName(fmt, picture.upscaler)],
          ["Кто масштабирует", scaled ? (SCALED_BY[scaled] || scaled) : null],
        ];
        if (Array.isArray(picture.shown)) {
          rows.push(["Показано", fmt.resolution(picture.shown),
            Array.isArray(picture.shown_at) ? `с отступом ${picture.shown_at[0]}, ${picture.shown_at[1]}` : null]);
        }
        pictureBody.append(h("p", { class: "home-picture__source" }, source), ui.kv(rows));
        if (scaled === "system" || scaled === "dxgi") {
          pictureBody.append(ui.chip({ label: "Картинку растягивает Windows, а не рантайм", icon: "alert", tone: "warn",
            title: "Размер цепочки показа не совпал с окном: Windows растягивает кадр сама, мягче, чем фильтр рантайма." }));
        }
        if (picture.upscaler === "stretch") {
          pictureBody.append(ui.chip({ label: "Без DLSS: лесенки на краях", icon: "alert", tone: "warn",
            title: "Без DLSS картинка просто растягивается: сглаживания нет." }));
        }
      } else if (mark || describe) {
        const d = mark ? {
          output: mark.output, render: mark.render, upscaler: mark.upscaler, scale: Number(mark.scale),
        } : { output: describe.output, render: describe.render, upscaler: describe.upscaler,
          scale: describe.render_scale };
        pictureBody.append(h("p", { class: "home-picture__source" },
          mark ? "По словам скрипта запуска" : "По выбранным настройкам: игра ещё не запускалась"),
        ui.kv([
          ["Вывод", fmt.resolution(d.output)],
          ["Рендер", fmt.resolution(d.render), known(d.scale) ? `масштаб ${fmt.num(d.scale, 3, { trim: true })}` : null],
          ["Масштабирование", upscalerName(fmt, d.upscaler)],
          ["Окно", describe && describe.fullscreen === true ? "во весь экран (без рамки)"
            : (describe && describe.fullscreen === false ? "в окне" : null)],
        ]));
      } else {
        pictureBody.append(ui.emptyState({ icon: "monitor", compact: true, title: "Нет данных о картинке",
          text: "Размеры появятся, когда раздел «Графика» опишет настройки или пройдёт первый запуск." }));
      }
      const aa = (picture && picture.upscaler) || (mark && mark.upscaler) || (describe && describe.upscaler);
      if (aa) {
        let words = "Сглаживания нет: без DLSS края ступенчатые";
        if (String(aa).startsWith("dlss")) {
          words = "Сглаживание: DLSS (игра рендерит со смещением и оставляет сглаживание апскейлеру)";
        } else if (aa === "title") {
          words = "Сглаживание: собственный апскейлер игры (путь Series X)";
        }
        pictureBody.append(h("p", { class: "home-picture__aa" }, ctx.icon("sparkles"), words));
      }
    }

    function renderPc() {
      const pre = model.preflight;
      pcBody.replaceChildren();
      if (!pre) {
        pcBody.append(model.preflightError ? ui.emptyState({ icon: "cpu", compact: true, title: "Нет данных",
          text: model.preflightError }) : ui.skeleton({ lines: 4 }));
        return;
      }
      const facts = pre.facts;
      const memory = pre.memory || {};
      const sample = model.sample || pre.latest || null;
      const card = mainCard(facts);
      const cpuLoad = pick(sample, "cpu_percent");
      const gpuLoad = pick(sample, "gpu_percent");
      const vramUsedMb = pick(sample, "vram_used_mb");
      const ramTotal = pick(sample, "ram_total_mb");
      const ramUsed = pick(sample, "ram_used_mb");
      const commitLimit = pick(sample, "commit_limit_mb");
      const commitUsed = pick(sample, "commit_used_mb");
      const ramFree = known(ramTotal) && known(ramUsed) ? ramTotal - ramUsed
        : (known(memory.ram_free_mb) ? memory.ram_free_mb : null);
      const commitFree = known(commitLimit) && known(commitUsed) ? commitLimit - commitUsed
        : (known(memory.commit_free_mb) ? memory.commit_free_mb : null);
      const tile = (icon, title, value, sub, load) => ui.card({ tile: true, class: "home-pc__tile" },
        h("div", { class: "home-pc__head" }, ctx.icon(icon), h("span", { class: "home-pc__title" }, title),
          known(load) ? ui.badge(`${fmt.num(load, 0)} %`, load > 90 ? "warn" : "info") : null),
        h("div", { class: "home-pc__value" }, value || fmt.DASH),
        sub ? h("div", { class: "home-pc__sub" }, sub) : null);
      if (!facts) {
        pcBody.append(h("p", { class: "muted home-pc__why" }, "Сведения о процессоре и видеокарте собирает раздел "
          + "«Мониторинг»: он их ещё не прислал."));
      }
      const driver = card && /nvidia|geforce/i.test(card.name) ? nvidiaDriver(card.driver) : (card && card.driver);
      pcBody.append(
        tile("cpu", "Процессор", facts && facts.cpu, facts && known(facts.threads)
          ? `${fmt.count(facts.cores, "ядро", "ядра", "ядер")}, ${fmt.count(facts.threads, "поток", "потока", "потоков")}`
          : null, cpuLoad),
        tile("gpu", "Видеокарта", card && card.name, driver ? `драйвер ${driver}` : null, gpuLoad),
        tile("memory", "ОЗУ", facts && known(facts.ram_gb) ? `${fmt.num(facts.ram_gb, 0)} ГБ`
          : (known(memory.ram_total_mb) ? fmt.gb(memory.ram_total_mb) : null),
        known(ramFree) ? `свободно ${fmt.gb(ramFree, 1)}${known(commitFree) ? ` ОЗУ и ${fmt.gb(commitFree, 1)} выделяемой памяти`
          + `${known(memory.commit_limit_mb) ? ` из ${fmt.gb(memory.commit_limit_mb, 0)}` : ""}` : ""}` : null),
        tile("layers", "Видеопамять", facts && known(facts.vram_gb) ? `${fmt.num(facts.vram_gb, 0)} ГБ`
          : (card && known(card.vram_gb) ? `${fmt.num(card.vram_gb, 0)} ГБ` : null),
          known(vramUsedMb) ? `занято ${fmt.gb(vramUsedMb, 1)}`
            : (facts && known(facts.vram_used_gb) ? `занято ${fmt.num(facts.vram_used_gb, 1)} ГБ` : null)));
      if (!busy()) {
        pcBody.append(h("p", { class: "home-pc__note" }, "Запуск Series S занимал около 26 ГБ выделенной памяти "
          + "(ОЗУ плюс файл подкачки, в Windows — commit) и 22 ГБ ОЗУ (замер 01.12.2026 на ПК с RTX 3060 12 ГБ и "
          + "32 ГБ ОЗУ). Лаунчер ничего не закрывает и файл подкачки не меняет: закройте лишние программы сами, если "
          + "памяти мало."));
      }
    }

    function sceneOf(entry) {
      const scene = obj(entry && entry.scene);
      return known(scene.frames) && scene.frames > 0 ? scene : null;
    }

    function renderLast() {
      lastBody.replaceChildren();
      if (model.historyError) {
        lastBody.append(ui.banner({ kind: "bad", title: "История запусков не прочиталась", text: model.historyError }));
        return;
      }
      if (!model.history) {
        lastBody.append(ui.skeleton({ lines: 4 }));
        return;
      }
      const runs = model.history.runs || [];
      const measured = runs.find((entry) => sceneOf(entry));
      if (!measured) {
        lastBody.append(ui.emptyState({ icon: "chart", title: "Замеров пока нет",
          text: runs.length ? `Последний запуск (${fmt.date(runs[0].when)}) до игровой сцены не дошёл: `
            + `${runs[0].verdict_text || fmt.DASH}.`
            : "Цифры появятся после первого запуска, который дойдёт до игровой сцены." }));
        return;
      }
      const scene = sceneOf(measured);
      const profile = measured.profile_name || (measured.describe && measured.describe.profile_name);
      const head = h("div", { class: "home-last__head" },
        h("span", {}, ctx.icon("clock"), fmt.date(measured.when)),
        profile ? h("span", {}, ctx.icon("sliders"), profile) : null,
        measured.console ? h("span", {}, ctx.icon("monitor"), CONSOLE_NAMES[measured.console] || measured.console)
          : null,
        known(scene.seconds) ? h("span", {}, ctx.icon("activity"), `сцена ${fmt.duration(scene.seconds)}, `
          + `${fmt.count(scene.frames, "кадр", "кадра", "кадров")}`) : null,
        ui.badge(measured.verdict_text ? measured.verdict_text.split(/[.;(]/)[0].trim() : fmt.DASH,
          measured.tone === "ok" ? "ok" : (measured.tone === "bad" ? "bad" : "warn")));
      const absent = "этот запуск такой цифры не записал";
      const stats = ui.grid({ min: "10.5rem" },
        ui.stat({ label: "Средний FPS", value: known(scene.fps_average) ? fmt.fps(scene.fps_average) : null,
          unit: "кадр/с", tone: "gradient", size: "l", why: absent }),
        ui.stat({ label: "Медиана", value: known(scene.fps_median) ? fmt.fps(scene.fps_median) : null,
          unit: "кадр/с", size: "l", why: absent,
          hint: known(scene.frame_ms_median) ? `кадр ${fmt.ms(scene.frame_ms_median)}` : "" }),
        ui.stat({ label: "1\u00a0% худших кадров",
          value: known(scene.fps_1_percent_low) ? fmt.fps(scene.fps_1_percent_low) : null,
          unit: "кадр/с", size: "l", why: absent, hint: "средний FPS самых медленных 1\u00a0% кадров сцены" }),
        ui.stat({ label: "0,1\u00a0% худших кадров",
          value: known(scene.fps_01_percent_low) ? fmt.fps(scene.fps_01_percent_low) : null,
          unit: "кадр/с", size: "l", why: "сборка этого запуска такой цифры не писала",
          hint: known(scene.fps_01_percent_low) ? "средний FPS самых медленных 0,1\u00a0% кадров сцены" : "" }),
        ui.stat({ label: "Самый долгий кадр", value: known(scene.frame_ms_longest)
          ? fmt.ms(scene.frame_ms_longest).replace(/\s?(мс|с)$/, "") : null,
        unit: known(scene.frame_ms_longest) ? (scene.frame_ms_longest >= 1000 ? "с" : "мс") : "",
        size: "l", why: absent, tone: known(scene.frame_ms_longest) && scene.frame_ms_longest >= 1000 ? "warn" : null }),
        ui.stat({ label: "Кадров дольше 250 мс", value: known(scene.frames_of_250_ms_or_more)
          ? fmt.int(scene.frames_of_250_ms_or_more) : null, size: "l", why: absent,
        hint: known(scene.frames_over_1_s) ? `из них дольше секунды: ${fmt.int(scene.frames_over_1_s)}` : "" }));
      lastBody.append(head, stats);
      const byCause = obj(obj(measured.long_frames).by_cause);
      const causes = runnerSlice().causes || DEFAULT_CAUSES;
      const entries = Object.entries(byCause).filter(([, n]) => known(n));
      const total = entries.reduce((sum, [, n]) => sum + n, 0);
      if (!measured.long_frames) {
        lastBody.append(h("p", { class: "muted" }, "Причины долгих кадров этот запуск не записал."));
      } else if (!total) {
        lastBody.append(h("p", { class: "muted" }, "Долгих кадров по разбору игры не было."));
      } else {
        lastBody.append(h("h3", { class: "home-last__sub" }, "Чем были долгие кадры"),
          ui.table({
            dense: true,
            caption: "Долгие кадры по причинам",
            columns: [
              { key: "cause", label: "Причина" },
              { key: "count", label: "Кадров", align: "right", render: (row) => ui.num(fmt.int(row.count)) },
              { key: "share", label: "Доля", align: "right", render: (row) => ui.num(fmt.percent(row.share)) },
            ],
            rows: entries.sort((a, b) => b[1] - a[1]).map(([key, n]) => ({
              cause: causes[key] || key, count: n, share: total ? (100 * n) / total : null,
            })),
          }));
      }
      const newest = runs[0];
      if (newest && newest !== measured) {
        lastBody.append(h("p", { class: "muted home-last__later" }, `Позже был запуск ${fmt.date(newest.when)} без `
          + `кадров сцены: ${newest.verdict_text || fmt.DASH}.`));
      }
    }

    function applyRun(run) {
      if (!run || typeof run !== "object") {
        return;
      }
      const ended = model.run && model.run.busy && !run.busy;
      receivedAt = Date.now();
      model.run = run;
      if (!run.busy) {
        model.status = null;
      }
      renderHero();
      renderStages();
      renderLive();
      renderPicture();
      renderBanners();
      if ((ended || (!run.busy && run.settled)) && model.lastEnded !== run.ended_at) {
        model.lastEnded = run.ended_at;
        loadHistory();
        loadPreflight();
      }
    }

    // ---------------------------------------------------------------- loading

    let preflightTimer = 0;
    async function loadPreflight() {
      try {
        model.preflight = await api.get("/api/runner/preflight");
        model.preflightError = null;
      } catch (err) {
        if (err && err.aborted) {
          return;
        }
        model.preflightError = err.message || String(err);
      }
      if (ctx.signal.aborted) {
        return;
      }
      renderPickers();
      renderBanners();
      renderPicture();
      renderPc();
    }
    function schedulePreflight() {
      clearTimeout(preflightTimer);
      preflightTimer = setTimeout(() => {
        loadPreflight();
        loadConfig();
      }, 250);
    }

    async function loadConfig() {
      try {
        const [schema, cfg] = await Promise.all([
          model.schema ? Promise.resolve(model.schema) : api.get("/api/config/schema"),
          api.get("/api/config/state"),
        ]);
        model.schema = schema;
        model.cfg = cfg;
        model.cfgError = null;
      } catch (err) {
        if (err && err.aborted) {
          return;
        }
        model.cfgError = err.message || String(err);
      }
      if (!ctx.signal.aborted) {
        renderPickers();
      }
    }

    async function loadHistory() {
      try {
        model.history = await api.get("/api/runner/history", { limit: 50 });
        model.historyError = null;
      } catch (err) {
        if (err && err.aborted) {
          return;
        }
        model.historyError = err.message || String(err);
      }
      if (ctx.signal.aborted) {
        return;
      }
      renderLast();
      renderPicture();
      renderStages();
    }

    async function loadLog() {
      try {
        const data = await api.get("/api/log", { limit: LOG_KEPT });
        const lines = (data.lines || []).slice(-LOG_KEPT);
        model.logSeq = data.seq || 0;
        model.lines = lines;
        logBox.setLines(lines);
        toEndBtn.setDisabled(true);
      } catch (err) {
        if (!(err && err.aborted)) {
          logBox.setLines([`Журнал не загрузился: ${err.message || err}`]);
        }
      }
    }

    // ---------------------------------------------------------------- events

    ctx.on("run", (run) => applyRun(run));
    ctx.on("status", (status) => {
      if (!status || typeof status !== "object") {
        return;
      }
      if (model.run && model.run.pid && status.pid && status.pid !== model.run.pid) {
        return;
      }
      model.status = status;
      pushPoint(status);
      renderLive();
      if (model.run && model.run.stage === "run") {
        renderStages();
      }
      renderPicture();
    });
    ctx.on("sample", (sample) => {
      model.sample = sample && typeof sample === "object" ? sample : null;
      if (model.preflight) {
        renderPc();
      }
    });
    ctx.on("log", (lines, event) => {
      if (!Array.isArray(lines) || (event && known(event.seq) && event.seq <= model.logSeq)) {
        return;
      }
      model.lines.push(...lines.map(String));
      if (model.lines.length > LOG_KEPT) {
        model.lines.splice(0, model.lines.length - LOG_KEPT);
      }
      logBox.append(lines.map(String));
    });
    ctx.on("state", (state) => {
      model.state = state || {};
      const run = runnerSlice().run;
      if (run && (!model.run || run.started_at !== model.run.started_at || run.busy !== model.run.busy)) {
        applyRun(run);
      }
      if (busy() && !model.status && runnerSlice().status) {
        model.status = runnerSlice().status;
        renderLive();
      }
      applyArt();
      renderPickers();
      renderBanners();
      schedulePreflight();
    });
    ctx.on("connection", (info) => {
      if (info && info.state === "open") {
        loadLog();
      }
    });
    ctx.every(1000, () => {
      if (busy()) {
        renderHero();
        renderStages();
      }
    });
    ctx.every(10000, () => {
      if (!document.hidden && !busy()) {
        loadPreflight();
      }
    });

    // ---------------------------------------------------------------- first paint

    applyArt();
    renderHero();
    renderPickers();
    renderBanners();
    renderStages();
    renderLive();
    renderPicture();
    renderPc();
    renderLast();
    loadPreflight();
    loadConfig();
    loadHistory();
    loadLog();

    return () => {
      clearTimeout(preflightTimer);
      fpsChart.destroy();
    };
  },
};
