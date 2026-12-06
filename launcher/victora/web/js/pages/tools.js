// VICTORA Engine Launcher — page "Инструменты" (owner: TOOLS).
// File verification against the package manifest, the shader cache, a dry run, the diagnostics report, the runtime's
// builds and NVIDIA's DLSS files, the logs, and the resets. Everything long is a job of backend/maintenance.py: the
// cards follow it (ctx.trackJob) with a progress bar and a cancel button, and show its last result.

const PROBLEMS = [
  ["missing", "Нет файла", "bad"],
  ["wrong_size", "Другой размер", "bad"],
  ["wrong_hash", "Не совпал SHA-256", "bad"],
  ["unreadable", "Не читается", "warn"],
];

// The words of the start script's "@leonida picture" line (the values in words: ctx.fmt.picture).
const PICTURE = [
  ["console", "Консоль"],
  ["output", "Вывод"],
  ["render", "Рендер"],
  ["upscaler", "Масштабирование"],
  ["dynamic", "Динамическое разрешение"],
  ["cap", "Ограничение кадров"],
  ["sharpen", "Резкость"],
  ["title", "Набор настроек игры"],
  ["anisotropy", "Анизотропия"],
  ["raytracing", "Трассировка лучей"],
  ["cushion_mb", "Запас выделенной памяти"],
];

export default {
  id: "tools",
  title: "Инструменты",
  icon: "tools",
  order: 70,

  async mount(el, ctx) {
    const { ui, fmt, api } = ctx;
    const { h } = ui;
    let data = null;
    let lastReport = null;

    // ---------------------------------------------------------------- helpers

    /** A progress bar with a cancel button that follows one job at a time (hidden while none runs). */
    function jobBar() {
      const bar = ui.progress({ size: "s" });
      let jobId = null;
      const cancel = ui.button({
        label: "Отменить", icon: "x", kind: "ghost", size: "s",
        onClick: () => (jobId ? api.post(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {}) : null),
      });
      const root = h("div", { class: "tl-job", hidden: true }, h("div", { class: "tl-job__bar" }, bar), cancel);
      root.busy = () => jobId !== null;
      root.follow = (id, onUpdate) => {
        jobId = id;
        root.hidden = false;
        bar.set({ label: "Запуск…", value: null, text: "" });
        cancel.setDisabled(false);
        return ctx.trackJob(id, (job) => {
          const share = Number.isFinite(job.done) && Number.isFinite(job.total) && job.total > 0
            ? job.done / job.total : null;
          bar.set({
            label: job.cancel_requested ? "Отменяется…" : (job.text || job.title || "Выполняется…"),
            value: share,
            text: share !== null ? fmt.share(share) : "",
          });
          cancel.setDisabled(Boolean(job.cancel_requested));
          if (typeof onUpdate === "function") {
            onUpdate(job);
          }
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

    /** What a job's end means for the user: the result, or a toast with why not. */
    function ended(job, okText) {
      if (job.state === "done") {
        if (okText !== false) {
          ctx.toast(okText || (job.result && job.result.text) || job.text || "Готово.", "ok");
        }
        return job.result || {};
      }
      if (job.state === "cancelled") {
        ctx.toast("Отменено.", "info");
      } else if (job.state === "failed") {
        ctx.toast(job.error || "Не удалось.", "bad");
      } else {
        ctx.toast(job.error || "Лаунчер не знает об этом задании: обновите страницу.", "warn");
      }
      return null;
    }

    /** In preview mode (--no-run) a command is not started: the dialog shows what would have run. */
    function dialog(options) {
      const made = ui.modal(options);
      made.el.classList.add("page-tools-dialog");
      return made;
    }

    /** `what` is the whole clause: "Сборка не запускалась". */
    function showPreview(answer, what) {
      const words = (answer.would_run || []).map((word) => (/\s/.test(word) ? `"${word}"` : word)).join(" ");
      return dialog({
        title: "Режим просмотра",
        icon: "eye",
        body: [
          h("p", {}, `${what}: лаунчер открыт с --no-run. Была бы выполнена команда:`),
          h("pre", { class: "tl-command selectable" }, words || "—"),
        ],
        actions: [{ label: "Понятно", kind: "primary", value: true, autofocus: true }],
      }).open();
    }

    async function copyText(text, shownNode) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Without the clipboard API: select the shown text itself (a node outside an open modal dialog is inert,
        // so a hidden textarea would not do) and copy the selection; it stays selected for Ctrl+C.
        if (!shownNode) {
          return false;
        }
        const range = document.createRange();
        range.selectNodeContents(shownNode);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        try {
          return document.execCommand("copy");
        } catch {
          return false;
        }
      }
    }

    const dateText = (unix) => (Number.isFinite(unix) ? `${fmt.date(unix)} (${fmt.ago(unix)})` : fmt.DASH);
    const files = (n) => fmt.count(n, "файл", "файла", "файлов");
    // What a clean-up plan removes, in words: "3 папки", "5 файлов", "2 файла и 1 папку".
    const planWhat = (plan) => fmt.list([
      plan.files ? files(plan.files) : null,
      plan.folders ? fmt.count(plan.folders, "папку", "папки", "папок") : null,
    ]);
    const blocked = () => Boolean(data && data.game_running);
    // A preparation of the shaders that works in the cache (this launcher's, a play start's, a Shader Center job's
    // or a warm's lock): the cache's clean-up and quarantine wait for it. { busy, source, why, pid } or null.
    const preparing = () => (data && data.preparing && data.preparing.busy ? data.preparing : null);
    const cacheBlocked = () => blocked() || Boolean(preparing());
    const cacheWhy = () => (preparing() ? preparing().why : blocked() ? "Недоступно, пока игра запущена" : "");
    const toShaders = (kind = "secondary") => ui.button({ label: "Открыть «Шейдеры»", icon: "layers", size: "s", kind,
      onClick: () => ctx.go("shaders") });
    // Two cards side by side that share the row (auto-fit: no empty column beside them on a wide window).
    const pair = (...children) => h("div", { class: "grid tl-pair" }, children);

    // ---------------------------------------------------------------- the page's frame

    const reportButton = ui.button({ label: "Отчёт для диагностики", icon: "file-text", kind: "primary",
      onClick: () => openReport() });
    el.append(ui.pageHeader({
      title: "Инструменты",
      subtitle: "Проверка файлов игры, кэш шейдеров, сборка рантайма и журналы. Всё выполняется на этом ПК, "
        + "без интернета.",
      actions: reportButton,
    }));
    const banners = h("div", { class: "tl-banners" });
    const loading = h("div", { class: "stack" }, ui.skeleton({ height: "10rem" }), ui.skeleton({ height: "14rem" }));
    el.append(banners, loading);

    try {
      data = await api.get("/api/maintenance/overview", null, { signal: ctx.signal });
    } catch (err) {
      loading.replaceWith(ui.banner({ kind: "bad", title: "Инструменты не открылись", text: err.message }));
      return () => {};
    }
    loading.remove();

    async function reload() {
      try {
        data = await api.get("/api/maintenance/overview", null, { signal: ctx.signal });
      } catch (err) {
        if (!err.aborted) {
          ctx.toast(err.message, "bad");
        }
        return;
      }
      renderAll();
    }

    function renderBanners() {
      banners.replaceChildren();
      if (data.game_running) {
        banners.append(ui.banner({
          kind: "warn", title: "Игра запущена",
          text: "Полная проверка, сборка, подготовка и очистка кэша, сброс настроек недоступны, пока игра не закрыта.",
        }));
      }
      const busy = preparing();
      if (busy) {
        banners.append(ui.banner({
          kind: "info", title: "Кэш шейдеров занят",
          text: `${busy.why} Очистка кэша шейдеров и перенос повреждённых файлов в карантин подождут конца подготовки.`,
          actions: toShaders(),
        }));
      }
    }

    // Whether a preparation works in the cache: asked every 10 s and after each start's or Shader Center's event, so
    // a warm started elsewhere greys the cache's buttons too (the server refuses them anyway).
    let busyAsked = false;
    async function refreshBusy() {
      if (busyAsked || !data) {
        return;
      }
      busyAsked = true;
      try {
        const answer = await api.get("/api/maintenance/overview", { only: "preparing" }, { signal: ctx.signal });
        const now = (answer && answer.preparing) || {};
        const before = data.preparing || {};
        if (Boolean(now.busy) !== Boolean(before.busy) || (now.why || "") !== (before.why || "")) {
          data.preparing = now;
          renderBanners();
          renderCache();
          renderPrep();
        }
      } catch {
        // (the launcher did not answer: the next tick asks again; the server refuses a move while busy anyway)
      } finally {
        busyAsked = false;
      }
    }

    // ---------------------------------------------------------------- Проверка файлов

    const verifyBody = h("div", { class: "stack" });
    const verifyJob = jobBar();
    const quickBtn = ui.button({ label: "Быстрая проверка", icon: "search", onClick: () => startVerify("quick") });
    const fullBtn = ui.button({ label: "Полная проверка (SHA-256)", icon: "shield-check",
      onClick: () => startVerify("full") });
    const verifyCard = ui.card({
      title: "Файлы игры", icon: "shield-check",
      subtitle: "Сверка вашей копии с манифестом пакета из репозитория: имя, размер и SHA-256 каждого файла.",
      footer: ui.row(quickBtn, fullBtn, h("span", { class: "tl-footnote" },
        "Лаунчер ничего не скачивает и файлы игры не меняет.")),
    }, verifyBody, verifyJob);

    function problemRows(last) {
      const rows = [];
      for (const [key, label, tone] of PROBLEMS) {
        for (const item of last[key] || []) {
          rows.push({ ...item, problem: label, tone });
        }
      }
      return rows;
    }

    function renderVerify() {
      verifyBody.replaceChildren();
      const man = data.manifest || {};
      const game = data.game || {};
      if (!man.ok) {
        verifyBody.append(ui.banner({ kind: "bad", title: "Манифест не прочитан", text: man.error || "" }));
      }
      // The folder is chosen on the Settings page (its system folder dialog): the one place a path comes from.
      const toSettings = () => ui.button({ label: "Настройки", icon: "settings", size: "s",
        onClick: () => ctx.go("settings") });
      if (!game.set) {
        verifyBody.append(ui.banner({ kind: "warn", title: "Папка игры не выбрана",
          text: "Укажите её на странице «Настройки» — тогда будет что проверять.", actions: toSettings() }));
      } else if (!game.exists) {
        verifyBody.append(ui.banner({ kind: "bad", title: "Папки игры нет", text: game.path,
          actions: toSettings() }));
      }
      verifyBody.append(ui.kv([
        ["Папка игры", game.path ? h("span", { class: "mono tl-path" }, game.path) : null,
          game.set && game.exists && !game.exe ? "в ней нет game_scarlett_master.exe" : null],
        ["Манифест", man.ok ? `${man.file}: ${files(man.files)}, ${fmt.bytes(man.bytes)}` : null],
      ]));
      const last = data.verify;
      if (!last) {
        verifyBody.append(ui.emptyState({
          compact: true, icon: "shield",
          title: "Проверок ещё не было",
          text: "Быстрая проверка сверит наличие и размер файлов за секунды, полная — ещё и SHA-256 каждого.",
        }));
      } else {
        const mode = last.mode === "full" ? "полная, SHA-256" : "быстрая, по размерам";
        verifyBody.append(ui.grid({ min: "10rem" },
          ui.stat({ label: "Проверено", value: fmt.int(last.checked),
            unit: fmt.plural(last.checked, "файл", "файла", "файлов"), size: "s" }),
          ui.stat({ label: "Совпало", value: fmt.int(last.ok), unit: fmt.plural(last.ok, "файл", "файла", "файлов"),
            size: "s",
            tone: last.problems ? null : "ok" }),
          ui.stat({ label: "Расхождений", value: fmt.int(last.problems), size: "s",
            tone: last.problems ? "bad" : "ok" }),
          ui.stat({ label: "Когда", value: fmt.ago(last.at), size: "s",
            hint: `${mode}, ${fmt.duration(last.seconds)}` })));
        if (last.problems) {
          verifyBody.append(ui.banner({
            kind: "warn", title: "Восстановите эти файлы из своей копии игры",
            text: "Лаунчер не скачивает игру и не исправляет её файлы: скопируйте их заново из того места, откуда "
              + "вы взяли пакет, и проверьте ещё раз.",
          }));
          verifyBody.append(ui.table({
            dense: true,
            columns: [
              { key: "name", label: "Файл", mono: true },
              { key: "problem", label: "Что не так", render: (r) => ui.badge(r.problem, r.tone) },
              { key: "expected", label: "Нужный размер", align: "right", nowrap: true, render: (r) => fmt.bytes(r.expected) },
              { key: "actual", label: "Сейчас", align: "right", nowrap: true,
                render: (r) => (Number.isFinite(r.actual) ? fmt.bytes(r.actual) : (r.why || null)) },
            ],
            rows: problemRows(last),
          }));
          const shown = problemRows(last).length;
          if (shown < last.problems) {
            verifyBody.append(h("p", { class: "muted" }, `Показаны первые ${shown} из ${last.problems}.`));
          }
        }
        ctx.badge("tools", last.problems ? last.problems : null, "bad");
      }
      const usable = man.ok && game.set && game.exists;
      quickBtn.setDisabled(!usable || verifyJob.busy());
      fullBtn.setDisabled(!usable || verifyJob.busy() || blocked());
      fullBtn.title = blocked() ? "Недоступно, пока игра запущена" : "";
    }

    async function startVerify(mode) {
      if (mode === "full") {
        const man = data.manifest || {};
        const yes = await ctx.confirm({
          title: "Полная проверка файлов?",
          icon: "shield-check",
          text: `Лаунчер прочитает все ${fmt.bytes(man.bytes)} игры и сверит SHA-256 каждого файла с манифестом. `
            + "Время зависит от скорости диска; чтение идёт с пониженным приоритетом, проверку можно отменить.\n\n"
            + "Пока она идёт, игру не запустить.",
          confirmLabel: "Проверить",
        });
        if (!yes) {
          return;
        }
      }
      const answer = await api.post("/api/maintenance/verify", { mode });
      await followVerify(answer.job);
    }

    async function followVerify(id) {
      quickBtn.setDisabled(true);
      fullBtn.setDisabled(true);
      const job = await verifyJob.follow(id);
      const result = ended(job, false);
      if (result) {
        ctx.toast(result.text || "Проверка закончена.", result.problems ? "warn" : "ok");
      }
      await reload();
    }

    // ---------------------------------------------------------------- Шейдеры и кэш

    const cacheBody = h("div", { class: "stack" });
    const cacheJob = jobBar();
    const scanBtn = ui.button({ label: "Проверить кэш", icon: "search", onClick: () => startCacheScan() });
    const moveBtn = ui.button({ label: "Перенести повреждённые", icon: "archive", onClick: () => quarantine() });
    const clearBtn = ui.button({ label: "Очистить кэш шейдеров", icon: "trash", kind: "danger",
      onClick: () => clearShaderCache() });
    // The Shader Center («Шейдеры») prepares, checks and repairs this cache; this card counts it and clears it.
    const cacheCard = ui.card({
      title: "Кэш шейдеров", icon: "layers",
      subtitle: "Переведённые шейдеры, собранные конвейеры и картинки в папке данных (cache-2). Подготовка, "
        + "проверка и восстановление кэша — на странице «Шейдеры».",
      actions: toShaders("ghost"),
      footer: ui.row(scanBtn, moveBtn, h("span", { class: "grow" }), clearBtn),
    }, cacheBody, cacheJob);

    function renderCache() {
      cacheBody.replaceChildren();
      const scan = data.cache;
      cacheBody.append(ui.kv([["Папка", h("span", { class: "mono tl-path" }, data.cache_folder)]]));
      if (!scan) {
        cacheBody.append(ui.emptyState({
          compact: true, icon: "layers", title: "Кэш ещё не проверялся",
          text: "Проверка посчитает размер кэша и найдёт файлы, которые точно повреждены.",
        }));
        moveBtn.setDisabled(true);
        clearBtn.setDisabled(cacheBlocked());
        clearBtn.title = cacheWhy();
        return;
      }
      if (!scan.exists) {
        cacheBody.append(ui.emptyState({ compact: true, icon: "layers", title: "Кэша ещё нет",
          text: "Он появится при первом запуске или подготовке шейдеров." }));
      } else {
        const parts = scan.parts || {};
        const part = (key, label) => ui.stat({
          label, value: fmt.bytes(parts[key] && parts[key].bytes), size: "s",
          hint: parts[key] ? files(parts[key].files) : null,
        });
        cacheBody.append(ui.grid({ min: "9rem" },
          ui.stat({ label: "Всего", value: fmt.bytes(scan.bytes), size: "s", hint: files(scan.files),
            tone: "accent" }),
          part("shaders", "Шейдеры"), part("pipelines", "Конвейеры"), part("images", "Картинки"),
          ui.stat({ label: "Повреждённых", value: fmt.int(scan.damaged_count), size: "s",
            tone: scan.damaged_count ? "warn" : "ok",
            hint: scan.damaged_count ? fmt.bytes(scan.damaged_bytes) : "пустые и недописанные файлы" })));
        if (scan.damaged && scan.damaged.length) {
          cacheBody.append(ui.table({
            dense: true,
            columns: [
              { key: "rel", label: "Файл в кэше", mono: true },
              { key: "why", label: "Почему", render: (r) => ui.badge(r.why, "warn") },
              { key: "bytes", label: "Размер", align: "right", nowrap: true, render: (r) => fmt.bytes(r.bytes) },
            ],
            rows: scan.damaged,
          }));
        }
      }
      const driver = scan.dxcache;
      cacheBody.append(ui.kv([
        ["Проверено", dateText(scan.at)],
        ["Кэш драйвера NVIDIA", driver && driver.exists ? `${fmt.bytes(driver.bytes)}, ${files(driver.files)}` : null,
          "Общий кэш драйвера, только для сведения: лаунчер его не трогает. Если он переполняется, поставьте в "
          + "панели NVIDIA «Размер кэша шейдеров» = «Без ограничений»."],
      ]));
      moveBtn.setDisabled(!scan.id || !scan.damaged_count || cacheBlocked());
      moveBtn.title = cacheWhy();
      clearBtn.setDisabled(cacheBlocked());
      clearBtn.title = cacheWhy();
    }

    async function startCacheScan() {
      const answer = await api.post("/api/maintenance/cache/scan", {});
      scanBtn.setDisabled(true);
      try {
        const job = await cacheJob.follow(answer.job);
        const result = ended(job, false);
        if (result) {
          data.cache = result;
          renderCache();
        }
      } finally {
        scanBtn.setDisabled(false);
      }
    }

    async function quarantine() {
      const scan = data.cache;
      if (!scan || !scan.id) {
        return;
      }
      const items = (scan.damaged || []).slice(0, 25).map((item) => `${item.rel} — ${item.why}`);
      if (scan.damaged_count > items.length) {
        items.push(`… и ещё ${scan.damaged_count - items.length}`);
      }
      // A broken file of the runtime's pipeline library takes the library's other files along (the server moves
      // host-pipelines.bin, .meta.json, .names and the pending .next together or not at all).
      const library = scan.damaged_library
        ? " Библиотека конвейеров (host-pipelines) переедет целиком, вместе с исправными файлами: библиотека, её "
          + "описание и список имён по отдельности бесполезны. Конвейеры из неё рантайм соберёт заново."
        : " Исправные шейдеры и конвейеры остаются на месте.";
      const yes = await ctx.confirm({
        title: `Перенести ${files(scan.damaged_count)} в карантин?`,
        icon: "archive",
        text: "Файлы переедут в папку cache-quarantine рядом с кэшем, с сохранением их мест: ничего не удаляется."
          + `${library} Рантайм сам переведёт заново то, чего не хватает.`,
        items,
        confirmLabel: "Перенести",
      });
      if (!yes) {
        return;
      }
      const answer = await api.post("/api/maintenance/cache/quarantine", { scan: scan.id, confirm: true });
      const job = await cacheJob.follow(answer.job);
      if (ended(job)) {
        await startCacheScan();
      }
    }

    async function cleanup(kind, extra = {}) {
      const plan = await api.get("/api/maintenance/cleanup", { kind, ...extra });
      if (plan.blocked) {
        ctx.toast(plan.blocked, "warn");
        return null;
      }
      if (!plan.count) {
        ctx.toast("Удалять нечего.", "info");
        return null;
      }
      // A library item stands for its files together: "pipelines\host-pipelines.bin (+ .meta.json, .names, .next)".
      const together = (item) => {
        const others = (item.members || []).filter((name) => !item.name.endsWith(name));
        return others.length ? ` (вместе с ${others.join(", ")})` : "";
      };
      const items = plan.items.slice(0, 30).map((item) => `${item.name}${together(item)} — ${fmt.bytes(item.bytes)}`);
      if (plan.count > items.length) {
        items.push(`… и ещё ${plan.count - items.length}`);
      }
      const cost = plan.cost ? `\n\nСледующий запуск заново переведёт шейдеры и соберёт конвейеры: это минуты (${plan.cost}).` : "";
      const keeps = plan.keeps && plan.keeps.length
        ? `\n\nОстаются на месте (их пишут только запуски игры и подготовка): ${plan.keeps.join(", ")}.` : "";
      const library = plan.items.some((item) => item.members && item.members.length)
        ? " Библиотека конвейеров переезжает только целиком, со своим описанием и списком имён." : "";
      const yes = await ctx.confirm({
        title: plan.aside ? `${plan.title}: перенести ${planWhat(plan)} в карантин?` : `${plan.title}: удалить ${planWhat(plan)}?`,
        danger: true,
        text: plan.aside
          ? `${fmt.bytes(plan.bytes)} из ${plan.folder} переедут в карантин кэша (cache-quarantine): насовсем их `
            + `удалит очистка «Карантин кэша».${library}${keeps}${cost}`
          : `Освободится ${fmt.bytes(plan.bytes)} в ${plan.folder}. Удаление необратимо.${cost}`,
        items,
        confirmLabel: plan.aside ? "Перенести" : "Удалить",
      });
      if (!yes) {
        return null;
      }
      const answer = await api.post("/api/maintenance/cleanup", { plan: plan.plan, confirm: true });
      const job = await cacheJob.follow(answer.job);
      return ended(job);
    }

    async function clearShaderCache() {
      if (await cleanup("shader-cache")) {
        await startCacheScan();
      }
    }

    // Подготовка шейдеров: the runner's own -PrepareOnly start (its "run" events), else a job of this module.
    const prepBar = ui.progress({ size: "s" });
    const prepState = h("div", { class: "tl-job", hidden: true }, h("div", { class: "tl-job__bar" }, prepBar));
    const prepJob = jobBar();
    const prepNote = h("p", { class: "muted", hidden: true });
    const prepEmpty = ui.emptyState({ compact: true, icon: "bolt", title: "В этом сеансе не запускалась",
      text: "Ход подготовки и её итог появятся здесь; её можно остановить в любой момент." });
    const prepBtn = ui.button({ label: "Подготовить шейдеры", icon: "bolt", onClick: () => prepare() });
    const prepStop = ui.button({ label: "Остановить", icon: "stop", kind: "ghost",
      onClick: () => api.post("/api/runner/stop", {}) });
    prepStop.hidden = true;
    let prepBusy = false;
    // (a preparation from elsewhere, a warm's lock or a Shader Center job, is not started a second time from here)
    const prepDisabled = () => blocked() || prepBusy || prepJob.busy() || Boolean(preparing())
      || (!data.runner && Boolean(data.config_error));
    // The button and the reason it is greyed, together: after each poll, run event and page render.
    function renderPrep() {
      prepBtn.setDisabled(prepDisabled());
      prepBtn.title = cacheWhy();
    }
    const prepCard = ui.card({
      title: "Подготовка шейдеров", icon: "bolt",
      subtitle: "Переводит все шейдеры игры в кэш и собирает конвейеры, которые рисовали прошлые запуски, — без "
        + "запуска игры (-PrepareOnly). Следующий старт пройдёт быстрее.",
      footer: ui.row(prepBtn, prepStop),
    }, prepEmpty, prepNote, prepState, prepJob);

    function showRun(run) {
      if (!run || run.kind !== "prepare") {
        return;
      }
      const busy = Boolean(run.busy);
      prepBusy = busy;
      prepEmpty.hidden = true;
      prepState.hidden = !busy;
      prepStop.hidden = !busy;
      renderPrep();
      const step = run.progress;
      if (busy) {
        const share = step && Number.isFinite(step.done) && Number.isFinite(step.total) && step.total > 0
          ? step.done / step.total : null;
        prepBar.set({ label: (step && step.text) || run.stage_title || "Подготовка…", value: share,
          text: share !== null ? fmt.share(share) : "" });
      }
      if (!busy && run.verdict_text) {
        prepNote.hidden = false;
        prepNote.textContent = `Последняя подготовка: ${run.verdict_text}`;
      }
    }

    async function prepare() {
      const answer = await api.post("/api/maintenance/run", { action: "prepare" });
      if (answer.preview) {
        await showPreview(answer, "Подготовка шейдеров не запускалась");
        return;
      }
      if (answer.run) {
        showRun(answer.run);
        return;
      }
      if (answer.job) {
        prepBtn.setDisabled(true);
        try {
          ended(await prepJob.follow(answer.job));
        } finally {
          renderPrep();
        }
      }
    }

    // ---------------------------------------------------------------- Диагностика

    const dryBody = h("div", { class: "stack" });
    const dryJob = jobBar();
    const dryBtn = ui.button({ label: "Пробный запуск", icon: "terminal", onClick: () => dryRun() });
    const dryCard = ui.card({
      title: "Пробный запуск", icon: "terminal",
      subtitle: "Скрипт запуска (-DryRun) покажет проверку памяти и все настройки текущего профиля и ничего не "
        + "запустит.",
      footer: ui.row(dryBtn),
    }, dryBody, dryJob);
    let dryPicture = null;

    function renderDry() {
      dryBody.replaceChildren();
      if (data.config_error) {
        dryBody.append(ui.banner({ kind: "warn", title: "Команда запуска не собирается", text: data.config_error }));
      }
      const profile = data.profile;
      // config.describe's ids in words (fmt: the same names as the Play and Graphics pages').
      dryBody.append(ui.kv([
        ["Профиль", profile ? profile.name || profile.id : null],
        ["Консоль и масштабирование", profile ? [profile.console ? fmt.consoleName(profile.console) : null,
          profile.upscaler ? fmt.upscaler(profile.upscaler) : null].filter(Boolean).join(", ") : null],
      ]));
      if (dryPicture) {
        dryBody.append(h("div", { class: "tl-subhead" }, "Что покажет запуск (по словам скрипта)"));
        dryBody.append(ui.kv(PICTURE.filter(([key]) => dryPicture[key] !== undefined)
          .map(([key, label]) => [label, fmt.picture(key, dryPicture[key])])));
      }
      dryBtn.setDisabled(Boolean(data.config_error) || dryJob.busy() || blocked());
    }

    async function dryRun() {
      const answer = await api.post("/api/maintenance/run", { action: "dry-run" });
      if (answer.preview) {
        await showPreview(answer, "Пробный запуск не выполнялся");
        return;
      }
      dryBtn.setDisabled(true);
      try {
        const result = ended(await dryJob.follow(answer.job));
        if (result && result.picture) {
          dryPicture = result.picture;
        }
      } finally {
        renderDry();
      }
    }

    const errorBody = h("div", { class: "stack" }, ui.skeleton({ lines: 2 }));
    const errorCard = ui.card({ title: "Последняя ошибка", icon: "alert",
      subtitle: "Строка, которой скрипт запуска назвал последнюю ошибку журнала.",
      actions: ui.iconButton({ icon: "refresh", label: "Обновить", onClick: () => loadError() }) }, errorBody);

    async function loadError() {
      try {
        const found = await api.get("/api/maintenance/logs/last-error");
        ui.append(ui.clear(errorBody), found.line
          ? h("pre", { class: "tl-command tl-command--bad selectable" }, found.line)
          : ui.emptyState({ compact: true, icon: "check-circle", title: "Ошибок не названо",
            text: "Ни вывод этого сеанса, ни последний запуск не назвали ошибку." }),
        found.source === "history" ? h("p", { class: "muted" }, `Из истории: запуск ${fmt.date(found.when)}.`) : null);
      } catch (err) {
        errorBody.replaceChildren(ui.banner({ kind: "bad", text: err.message }));
      }
    }

    const output = ui.logView({ empty: "Вывод команд появится здесь.", label: "Вывод команд" });
    const outputCard = ui.card({
      title: "Вывод команд", icon: "terminal",
      subtitle: "Что печатают команды, запущенные из лаунчера: проверки, сборка, подготовка, игра.",
      actions: ui.button({ label: "Очистить вид", icon: "x", kind: "ghost", size: "s", onClick: () => output.clear() }),
    }, output);
    let outputSeq = 0;
    api.get("/api/log", { limit: 400 }).then((tail) => {
      outputSeq = tail.seq || 0;
      output.setLines(tail.lines || []);
    }, () => {});
    ctx.on("log", (lines, event) => {
      if (event && Number.isFinite(event.seq) && event.seq <= outputSeq) {
        return;
      }
      output.append(Array.isArray(lines) ? lines : [String(lines)]);
    });

    // ---------------------------------------------------------------- Рантайм

    const buildBody = h("div", { class: "stack" });
    const buildJob = jobBar();
    const buildBtn = ui.button({ label: "Пересобрать", icon: "refresh", onClick: () => build("build") });
    const buildPlayBtn = ui.button({ label: "Собрать play (LTO)", icon: "package", onClick: () => build("build-play") });
    const buildCard = ui.card({
      title: "Сборки рантайма", icon: "package",
      subtitle: "leonida.exe, который запускает игру: diag собирает скрипт запуска сам, play — быстрее, но собирается дольше.",
      footer: ui.row(buildBtn, buildPlayBtn, h("span", { class: "tl-footnote" }, "LTO-сборка: несколько минут.")),
    }, buildBody, buildJob);

    function buildTile(info) {
      const title = info.profile === "play" ? "play (LTO)" : "diag";
      const badges = [];
      if (info.exists) {
        badges.push(info.dlss ? ui.badge("с DLSS", "ok") : ui.badge("без DLSS", "warn"));
        for (const word of info.features.filter((f) => f !== "dlss")) {
          badges.push(ui.badge(word));
        }
      }
      return ui.card({ tile: true, title, icon: info.exists ? "check-circle" : "x-circle",
        tone: info.exists ? null : "warn" },
      info.exists
        ? ui.kv([["Собрана", dateText(info.built)], ["Размер", fmt.bytes(info.bytes)]])
        : h("p", { class: "muted" }, info.profile === "play"
          ? "Не собрана. Скрипт запуска берёт её только с -Build play."
          : "Не собрана. Скрипт запуска соберёт её сам при первом запуске."),
      badges.length ? ui.row(...badges) : null);
    }

    function renderBuilds() {
      buildBody.replaceChildren(pair(...data.builds.map(buildTile)));
      const off = !data.windows || buildJob.busy() || blocked();
      buildBtn.setDisabled(off);
      buildPlayBtn.setDisabled(off);
    }

    async function build(action) {
      const play = action === "build-play";
      const yes = await ctx.confirm({
        title: play ? "Собрать рантайм play?" : "Пересобрать рантайм?",
        icon: "package",
        text: (play
          ? "build-nvidia.ps1 -Profile play соберёт leonida.exe с оптимизацией между модулями (LTO): несколько минут, "
            + "процессор будет загружен полностью."
          : "build-nvidia.ps1 пересоберёт leonida.exe (профиль diag), с DLSS, если файлы NVIDIA на месте.")
          + "\n\nПока идёт сборка, игру не запустить. Ход сборки — в «Выводе команд».",
        confirmLabel: "Собрать",
      });
      if (!yes) {
        return;
      }
      const answer = await api.post("/api/maintenance/run", { action, confirm: true });
      if (answer.preview) {
        await showPreview(answer, "Сборка не запускалась");
        return;
      }
      buildBtn.setDisabled(true);
      buildPlayBtn.setDisabled(true);
      ended(await buildJob.follow(answer.job));
      await reload();
    }

    const dlssBody = h("div", { class: "stack" });
    const dlssJob = jobBar();
    const dlssBtn = ui.button({ label: "Скачать файлы DLSS", icon: "download", onClick: () => getDlss() });
    const dlssCard = ui.card({
      title: "Файлы NVIDIA DLSS", icon: "download",
      subtitle: "DLSS — единственное сглаживание рантайма: без него картинка просто растягивается, с лесенками на краях.",
      footer: ui.row(dlssBtn),
    }, dlssBody, dlssJob);

    function renderDlss() {
      const dlss = data.dlss;
      dlssBody.replaceChildren(ui.kv([
        ["nvngx_dlss.dll", dlss.present ? ui.row(ui.badge("на месте", "ok"), fmt.bytes(dlss.bytes))
          : ui.badge("нет", "warn")],
        ["FidelityFX (AMD)", dlss.amd_present ? ui.badge("файлы есть", "ok") : ui.badge("файлов нет", "info"),
          dlss.amd_present ? null : "Без подписанных библиотек AMD генерация кадров FSR 3 недоступна."],
      ]));
      dlssBtn.setLabel(dlss.present ? "Скачать заново" : "Скачать файлы DLSS");
      dlssBtn.setDisabled(!data.windows || !dlss.script || dlssJob.busy() || blocked());
    }

    async function getDlss() {
      const plan = (data.dlss && data.dlss.plan) || { streamline: true };
      const what = plan.streamline
        ? "Get-NVIDIA-DLSS.cmd скачает около 70 МБ с GitHub самой NVIDIA: github.com/NVIDIA/DLSS (около 60 МБ) "
          + "и файлы генерации кадров из github.com/NVIDIA-RTX/Streamline (около 10 МБ, вынимаются из архива по "
          + "частям). Если сервер не отдаст архив по частям, скрипт скачает его целиком — ещё около 263 МБ."
        : "Get-NVIDIA-DLSS.cmd -NoStreamline скачает только файлы DLSS — около 60 МБ с github.com/NVIDIA/DLSS, "
          + "GitHub самой NVIDIA. Файлы Streamline не нужны: они служат только генерации кадров DLSS, а ей нужна "
          + "RTX 40/50.";
      const yes = await ctx.confirm({
        title: "Скачать файлы DLSS у NVIDIA?",
        icon: "download",
        text: `${what} Всё ляжет в папку d3d12\\nvidia-sdk. Это файлы NVIDIA под её лицензиями; лицензии `
          + "сохраняются рядом с ними.\n\nЭто единственная загрузка, которую делает лаунчер. После неё рантайм "
          + "надо пересобрать (скрипт запуска сделает это сам).",
        confirmLabel: "Скачать",
      });
      if (!yes) {
        return;
      }
      const answer = await api.post("/api/maintenance/run", { action: "get-dlss", confirm: true });
      if (answer.preview) {
        await showPreview(answer, "Загрузка не начиналась");
        return;
      }
      dlssBtn.setDisabled(true);
      ended(await dlssJob.follow(answer.job));
      await reload();
    }

    const linkBody = h("div", { class: "stack" });
    const linkBtn = ui.button({ label: "Создать ярлык", icon: "link", onClick: () => makeShortcut() });
    const linkCard = ui.card({
      title: "Ярлык на рабочем столе", icon: "link",
      subtitle: "«VICTORA Engine Launcher» с иконкой лаунчера, указывает на VictoraLauncher.bat этого репозитория.",
      footer: ui.row(linkBtn),
    }, linkBody);

    function renderShortcut() {
      const link = data.shortcut || {};
      linkBody.replaceChildren(ui.kv([
        ["Ярлык", link.exists ? ui.badge("есть", "ok") : ui.badge("нет", "info")],
        ["Где", link.path ? h("span", { class: "mono tl-path" }, link.path) : null],
      ]));
      linkBtn.setLabel(link.exists ? "Создать заново" : "Создать ярлык");
      linkBtn.setDisabled(!data.windows || !link.target_exists);
    }

    async function makeShortcut() {
      const answer = await api.post("/api/maintenance/shortcut", {});
      if (answer.preview) {
        await showPreview(answer, "Ярлык не создавался");
        return;
      }
      ended(await ctx.trackJob(answer.job));
      await reload();
    }

    // ---------------------------------------------------------------- Журналы

    const logsBody = h("div", { class: "stack" }, ui.skeleton({ lines: 3 }));
    const logsCard = ui.card({
      title: "Журналы запусков", icon: "file-text",
      subtitle: "play-*.log из %LOCALAPPDATA%\\Leonida\\logs; скрипт запуска сам хранит пять последних.",
      actions: ui.row(
        ui.iconButton({ icon: "refresh", label: "Обновить список", onClick: () => loadLogs() }),
        ui.button({ label: "Открыть папку", icon: "folder-open", size: "s",
          onClick: () => openThing({ what: "logs" }) })),
    }, logsBody);

    async function openThing(body) {
      const answer = await api.post("/api/maintenance/open", body);
      if (answer && answer.preview) {
        ctx.toast(`Режим просмотра: открылось бы ${answer.would_open}`, "info");
      }
    }

    function verdictCell(row) {
      if (!row.run) {
        return null;
      }
      const run = row.run;
      const fps = Number.isFinite(run.fps) ? `сцена ${fmt.fps(run.fps)} FPS` : null;
      return h("div", { class: "tl-verdict" },
        ui.badge(run.verdict || "—", run.tone === "ok" ? "ok" : run.tone === "bad" ? "bad" : run.tone === "warn" ? "warn" : "info"),
        fps ? h("span", { class: "muted" }, fps) : null);
    }

    async function loadLogs() {
      let list;
      try {
        list = await api.get("/api/maintenance/logs");
      } catch (err) {
        logsBody.replaceChildren(ui.banner({ kind: "bad", text: err.message }));
        return;
      }
      if (!list.logs.length) {
        logsBody.replaceChildren(ui.emptyState({ icon: "file-text", title: "Журналов нет",
          text: list.exists ? "Они появятся после запуска игры с журналом (-QuietLog или -Log)."
            : "Папки журналов ещё нет: её создаст первый запуск." }));
        return;
      }
      logsBody.replaceChildren(ui.table({
        columns: [
          { key: "modified", label: "Изменён", nowrap: true, sortable: true, render: (r) => fmt.date(r.modified) },
          { key: "name", label: "Файл", mono: true, render: (r) => (r.kept
            ? h("span", {}, r.name, " ", ui.badge("сохранён", "info")) : r.name) },
          { key: "bytes", label: "Размер", align: "right", nowrap: true, sortable: true, render: (r) => fmt.bytes(r.bytes) },
          { key: "run", label: "Запуск", render: verdictCell },
          { key: "actions", label: "", align: "right", nowrap: true, render: (r) => ui.row(
            ui.iconButton({ icon: "eye", label: `Показать ${r.name}`, size: "s", onClick: () => viewLog(r) }),
            ui.iconButton({ icon: "external", label: `Открыть ${r.name} в редакторе`, size: "s",
              onClick: () => openThing({ what: "log", id: r.id }) })) },
        ],
        rows: list.logs,
      }));
    }

    async function viewLog(row) {
      let count = 400;
      const view = ui.logView({ nowrap: true, empty: "Журнал пуст.", label: `Журнал ${row.name}` });
      const info = h("div", { class: "stack" });
      async function load() {
        const tail = await api.get("/api/maintenance/logs/tail", { id: row.id, lines: count });
        view.setLines(tail.lines);
        ui.append(ui.clear(info),
          tail.error_line ? ui.banner({ kind: "warn", title: "Последняя ошибка журнала", text: tail.error_line }) : null,
          h("p", { class: "muted" }, `${fmt.bytes(tail.bytes)}, изменён ${fmt.date(tail.modified)}`
            + (tail.partial ? `; показаны последние ${fmt.count(tail.lines.length, "строка", "строки", "строк")}` : "")
            + ". Цветовые коды убраны, строки длиннее 2000 знаков обрезаны."));
      }
      const pick = ui.segmented({
        ariaLabel: "Сколько строк показать", size: "s", value: count,
        options: [{ value: 400, label: "400 строк" }, { value: 1000, label: "1000" }, { value: 4000, label: "4000" }],
        onChange: (next) => {
          count = next;
          return load();
        },
      });
      await load();
      await dialog({
        title: row.name, icon: "file-text", size: "xl",
        body: [ui.row(pick), info, view],
        actions: [
          { label: "Открыть в редакторе", icon: "external", onClick: async () => {
            await openThing({ what: "log", id: row.id });
            return false;
          } },
          { label: "Закрыть", kind: "primary", value: true, autofocus: true },
        ],
      }).open();
    }

    // ---------------------------------------------------------------- Сброс

    const resetBtn = ui.button({ label: "Сбросить настройки лаунчера", icon: "undo", kind: "danger",
      onClick: () => resetSettings() });
    const resetCard = ui.card({
      title: "Настройки лаунчера", icon: "undo",
      subtitle: "Графика, управление, внешний вид — файлы victora\\*.json. Сначала копируются в victora\\backup-<время>; "
        + "история запусков, замеры профилей и папки игры остаются.",
      footer: ui.row(resetBtn),
    });
    const titleBtn = ui.button({ label: "Вернуть графику игры к исходной", icon: "history",
      onClick: () => resetTitleGraphics() });
    const titleCard = ui.card({
      title: "Графика игры", icon: "history",
      subtitle: "Перед запуском скрипт пишет файл настроек графики игры, а первый файл хранит как settings.xml.original. "
        + "Эта кнопка просит следующий запуск вернуть его (-TitleGraphics original).",
      footer: ui.row(titleBtn),
    });

    async function resetSettings() {
      const preview = await api.get("/api/maintenance/reset/settings");
      if (!preview.files.length) {
        ctx.toast("Сбрасывать нечего: настройки лаунчера ещё не записаны.", "info");
        return;
      }
      const yes = await ctx.confirm({
        title: "Сбросить настройки лаунчера?",
        danger: true,
        text: `Эти файлы будут скопированы в ${preview.folder}\\backup-<время> и удалены; лаунчер вернётся к `
          + "настройкам по умолчанию." + (preview.kept.length ? ` Остаются: ${preview.kept.join(", ")}.` : ""),
        items: preview.files,
        confirmLabel: "Сбросить",
      });
      if (!yes) {
        return;
      }
      const answer = await api.post("/api/maintenance/reset/settings", { confirm: true });
      ctx.toast(answer.text, "ok");
      await ctx.refresh();
    }

    async function resetTitleGraphics() {
      const yes = await ctx.confirm({
        title: "Вернуть графику игры к исходной?",
        text: "Следующий запуск вернёт файл настроек графики игры к первым значениям (из settings.xml.original): "
          + "набор «Исходный файл игры», анизотропия и отдельные ключи — «Как в наборе», размытие в движении "
          + "выключено, поэтому поверх ничего не запишется. Профиль станет «Свои настройки»; набор графики можно "
          + "снова выбрать на странице «Графика».",
        confirmLabel: "Вернуть",
      });
      if (!yes) {
        return;
      }
      const answer = await api.post("/api/maintenance/reset/title-graphics", { confirm: true });
      ctx.toast(answer.text, "ok");
      await ctx.refresh();
    }

    // ---------------------------------------------------------------- the report

    async function openReport() {
      const answer = await api.post("/api/maintenance/report", {});
      const job = await ctx.trackJob(answer.job);
      const result = ended(job, false);
      if (!result) {
        return;
      }
      lastReport = result.text;
      const text = h("pre", { class: "tl-report selectable", tabindex: "0", "aria-label": "Текст отчёта" }, lastReport);
      await dialog({
        title: "Отчёт для диагностики", icon: "file-text", size: "xl",
        body: [
          h("p", { class: "muted" }, "Версии, сборки, этот ПК, профиль и последние запуски. Путь к папке игры и имя "
            + "пользователя заменены; файлов игры в отчёте нет. Вставьте его в сообщение об ошибке."),
          text,
        ],
        actions: [
          { label: "Сохранить в файл", icon: "save", onClick: async () => {
            const saved = await api.post("/api/maintenance/report/save", {});
            if (saved.saved) {
              ctx.toast(`Сохранено: ${saved.saved}`, "ok");
            }
            return false;
          } },
          { label: "Скопировать", icon: "copy", onClick: async () => {
            const copied = await copyText(lastReport, text);
            ctx.toast(copied ? "Отчёт скопирован." : "Текст отчёта выделен: нажмите Ctrl+C, чтобы скопировать.",
              copied ? "ok" : "info");
            return false;
          } },
          { label: "Закрыть", kind: "primary", value: true, autofocus: true },
        ],
      }).open();
    }

    // ---------------------------------------------------------------- layout

    el.append(
      ui.section({ title: "Проверка файлов" }, verifyCard),
      ui.section({ title: "Шейдеры и кэш" }, pair(cacheCard, prepCard)),
      ui.section({ title: "Диагностика" }, pair(dryCard, errorCard), outputCard),
      ui.section({ title: "Рантайм" }, buildCard, pair(dlssCard, linkCard)),
      ui.section({ title: "Журналы" }, logsCard),
      ui.section({ title: "Сброс" }, pair(resetCard, titleCard)),
    );

    function renderAll() {
      renderBanners();
      renderVerify();
      renderCache();
      renderDry();
      renderBuilds();
      renderDlss();
      renderShortcut();
      renderPrep();
      resetBtn.setDisabled(blocked());
      titleBtn.setDisabled(Boolean(data.config_error));
    }

    renderAll();
    loadLogs();
    loadError();

    // Jobs of this module that were already running when the page opened: follow them.
    const running = data.jobs || {};
    for (const [name, job] of Object.entries(running)) {
      if (name === "verify-quick" || name === "verify-full") {
        followVerify(job.id);
      } else if (name === "cache-scan" || name === "cache-quarantine" || name === "cleanup") {
        cacheJob.follow(job.id).then((end) => ended(end, false)).then(reload);
      } else if (name === "dry-run") {
        dryJob.follow(job.id).then((end) => ended(end, false));
      } else if (name === "build" || name === "build-play") {
        buildJob.follow(job.id).then((end) => ended(end, false)).then(reload);
      } else if (name === "get-dlss") {
        dlssJob.follow(job.id).then((end) => ended(end, false)).then(reload);
      } else if (name === "prepare") {
        prepJob.follow(job.id).then((end) => ended(end, false));
      }
    }
    const state = ctx.state() || {};
    if (state.runner && state.runner.run) {
      showRun(state.runner.run);
    }
    let wasRunning = Boolean(data.game_running);
    let wasBusy = null;
    let wasStage = null;
    ctx.on("run", (run) => {
      showRun(run);
      const now = Boolean(run && run.running);
      if (now !== wasRunning) {
        wasRunning = now;
        reload();
      }
      // A start that begins or ends its preparation (-PrepareOnly, or a play start's shader stages) changes what
      // the cache's buttons may do.
      const busy = Boolean(run && run.busy);
      const stage = (run && run.stage) || null;
      if (busy !== wasBusy || stage !== wasStage) {
        wasBusy = busy;
        wasStage = stage;
        refreshBusy();
      }
      if (run && !run.busy && run.verdict) {
        loadLogs();
        loadError();
      }
    });
    ctx.on("shaders", () => refreshBusy());
    ctx.every(10000, () => refreshBusy());

    return () => {};
  },
};
