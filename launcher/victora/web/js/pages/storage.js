// VICTORA Engine Launcher — page "Хранилище" (owner: TOOLS).
// The PC's fixed drives, what takes room (counted by a job of backend/maintenance.py from the real folders), the
// folders with "open", and the clean-ups: each one shows what goes and how much it frees before anything is deleted.
// Saves and the game folder are never cleaned here; the shader cache only by its own red button.

const KINDS_NOTE = {
  game: "ваша копия игры",
  cache: "переведённые шейдеры и конвейеры",
  saves: "сохранения игры",
  save_backups: "ZIP-копии и удалённые сохранения",
  quarantine: "повреждённые файлы кэша",
  data_other: "временные файлы и настройки игры",
  logs: "журналы запусков и замеры",
  captures: "снимки F9",
  screenshots: "скриншоты F4",
  dxcache: "кэш драйвера, общий для всех игр",
  builds: "leonida.exe и файлы сборки",
};

const CLEANUP_CARDS = [
  {
    kind: "logs", title: "Старые журналы", icon: "file-text",
    text: "play-*.log старше пяти последних (скрипт запуска обычно удаляет их сам) и папки замеров measure-*, "
      + "кроме пяти новых. Папку kept не трогает.",
  },
  {
    kind: "quarantine", title: "Карантин кэша", icon: "archive",
    text: "Повреждённые файлы кэша, которые сюда перенесла проверка. Если игра работает нормально, они не нужны.",
  },
  {
    kind: "captures", title: "Старые захваты кадров", icon: "image",
    text: "Снимки F9 в папке captures, изменённые раньше выбранного срока.",
  },
  {
    kind: "shader-cache", title: "Кэш шейдеров", icon: "trash", danger: true,
    text: "Удаляет переведённые шейдеры, собранные конвейеры и картинки (cache-2). Нужно только при поломке кэша: "
      + "следующий запуск соберёт всё заново, это минуты.",
  },
];

export default {
  id: "storage",
  title: "Хранилище",
  icon: "hard-drive",
  order: 80,

  async mount(el, ctx) {
    const { ui, fmt, api } = ctx;
    const { h } = ui;
    let info = null;
    let view = "all";
    let captureDays = 30;

    // ---------------------------------------------------------------- a job bar (as on the tools page)

    function jobBar() {
      const bar = ui.progress({ size: "s" });
      let jobId = null;
      const cancel = ui.button({
        label: "Отменить", icon: "x", kind: "ghost", size: "s",
        onClick: () => (jobId ? api.post(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {}) : null),
      });
      const root = h("div", { class: "st-job", hidden: true }, h("div", { class: "st-job__bar" }, bar), cancel);
      root.busy = () => jobId !== null;
      root.follow = (id) => {
        jobId = id;
        root.hidden = false;
        bar.set({ label: "Запуск…", value: null, text: "" });
        cancel.setDisabled(false);
        return ctx.trackJob(id, (job) => {
          const share = Number.isFinite(job.done) && Number.isFinite(job.total) && job.total > 0
            ? job.done / job.total : null;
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

    function ended(job, quiet) {
      if (job.state === "done") {
        if (!quiet) {
          ctx.toast((job.result && job.result.text) || job.text || "Готово.", "ok");
        }
        return job.result || {};
      }
      ctx.toast(job.state === "cancelled" ? "Отменено." : (job.error || "Не удалось."),
        job.state === "cancelled" ? "info" : "bad");
      return null;
    }

    const files = (n) => fmt.count(n, "файл", "файла", "файлов");
    // What a clean-up plan removes, in words: "3 папки", "5 файлов", "2 файла и 1 папку".
    const planWhat = (plan) => fmt.list([
      plan.files ? files(plan.files) : null,
      plan.folders ? fmt.count(plan.folders, "папку", "папки", "папок") : null,
    ]);

    // ---------------------------------------------------------------- frame

    const scanBtn = ui.button({ label: "Пересчитать", icon: "refresh", kind: "primary", onClick: () => rescan(true) });
    el.append(ui.pageHeader({
      title: "Хранилище",
      subtitle: "Где лежат игра, кэши и сохранения, сколько места они занимают и что можно безопасно убрать.",
      actions: scanBtn,
    }));
    const scanJob = jobBar();
    const loading = h("div", { class: "stack" }, ui.skeleton({ height: "8rem" }), ui.skeleton({ height: "12rem" }));
    el.append(scanJob, loading);

    try {
      info = await api.get("/api/maintenance/storage", null, { signal: ctx.signal });
    } catch (err) {
      loading.replaceWith(ui.banner({ kind: "bad", title: "Хранилище не открылось", text: err.message }));
      return () => {};
    }
    loading.remove();

    async function reload() {
      try {
        info = await api.get("/api/maintenance/storage", null, { signal: ctx.signal });
      } catch (err) {
        if (!err.aborted) {
          ctx.toast(err.message, "bad");
        }
        return;
      }
      renderAll();
    }

    async function rescan(force) {
      const answer = await api.post("/api/maintenance/storage/scan", { force: Boolean(force) });
      await followScan(answer.job);
    }

    async function followScan(id) {
      scanBtn.setDisabled(true);
      try {
        const job = await scanJob.follow(id);
        ended(job, true);
      } finally {
        scanBtn.setDisabled(false);
      }
      await reload();
    }

    // ---------------------------------------------------------------- Диски

    const disksBody = h("div");

    function diskCard(disk) {
      const share = disk.total > 0 ? disk.used / disk.total : null;
      const freeShare = disk.total > 0 ? disk.free / disk.total : 1;
      const tone = freeShare < 0.08 ? "bad" : freeShare < 0.15 ? "warn" : null;
      return ui.card({ title: `Диск ${disk.drive}`, icon: "hard-drive", tone: tone === "bad" ? "bad" : null },
        ui.progress({ label: "Занято", value: share, text: fmt.share(share), tone, size: "l" }),
        ui.row(ui.num(fmt.bytes(disk.free)), h("span", { class: "muted" }, `свободно из ${fmt.bytes(disk.total)}`)),
        disk.roles.length
          ? ui.row(...disk.roles.map((role) => ui.chip({ label: role, tone: "accent" })))
          : h("p", { class: "muted" }, "Лаунчер здесь ничего не хранит."));
    }

    function renderDisks() {
      disksBody.replaceChildren(info.disks.length
        ? h("div", { class: "grid st-fit" }, info.disks.map(diskCard))
        : ui.emptyState({ icon: "hard-drive", title: "Дисков не нашлось", text: "Windows не назвала ни одного диска." }));
    }

    // ---------------------------------------------------------------- Что занимает место

    const usageBody = h("div", { class: "stack" });
    const viewPick = ui.segmented({
      ariaLabel: "Что показать", size: "s", value: view,
      options: [{ value: "all", label: "Всё" }, { value: "nogame", label: "Без игры" }],
      onChange: (next) => {
        view = next;
        renderUsage();
      },
    });
    const usageCard = ui.card({ title: "По видам данных", icon: "chart", actions: viewPick,
      subtitle: "Игра, кэши, сохранения, журналы и сборки — по настоящим размерам папок." }, usageBody);

    function drivesOf(id) {
      const folder = info.scan && info.scan.folders ? info.scan.folders[id === "data_other" ? "data" : id] : null;
      const path = folder && folder.path;
      return typeof path === "string" && /^[A-Za-z]:/.test(path) ? path.slice(0, 2).toUpperCase() : null;
    }

    function renderUsage() {
      usageBody.replaceChildren();
      const scan = info.scan;
      if (!scan || !Array.isArray(scan.kinds)) {
        usageBody.append(scanJob.busy()
          ? ui.skeleton({ lines: 3 })
          : ui.emptyState({ icon: "chart", title: "Ещё не подсчитано",
            text: "Нажмите «Пересчитать»: лаунчер обойдёт папки и посчитает их размер." }));
        return;
      }
      const kinds = scan.kinds.filter((kind) => kind.bytes > 0 && (view === "all" || kind.id !== "game"));
      const total = kinds.reduce((sum, kind) => sum + kind.bytes, 0);
      if (!total) {
        usageBody.append(ui.emptyState({ compact: true, icon: "chart", title: "Пусто",
          text: "В известных лаунчеру папках пока ничего нет." }));
        return;
      }
      const summary = kinds.map((kind) => `${kind.label}: ${fmt.bytes(kind.bytes)}`).join("; ");
      usageBody.append(
        ui.row(ui.stat({ label: view === "all" ? "Всего в известных папках" : "Всего без игры", value: fmt.bytes(total),
          size: "l", tone: "gradient", plain: true }),
        h("span", { class: "muted" }, `подсчитано ${fmt.ago(scan.at)}`)),
        h("div", { class: "st-bar", role: "img", "aria-label": summary },
          kinds.map((kind) => h("div", {
            class: "st-bar__seg", dataset: { kind: kind.id }, title: `${kind.label}: ${fmt.bytes(kind.bytes)}`,
            style: { flexGrow: String(kind.bytes / total) },
          }))),
        h("ul", { class: "st-legend" }, kinds.map((kind) => h("li", { class: "st-legend__item" },
          h("span", { class: "st-legend__swatch", dataset: { kind: kind.id }, "aria-hidden": "true" }),
          h("span", { class: "st-legend__name" }, kind.label,
            h("span", { class: "st-legend__note" }, KINDS_NOTE[kind.id] || "")),
          drivesOf(kind.id) ? ui.badge(drivesOf(kind.id)) : h("span"),
          h("span", { class: "st-legend__size" }, ui.num(fmt.bytes(kind.bytes))),
          h("span", { class: "st-legend__share muted" }, fmt.share(kind.bytes / total))))),
      );
      const game = scan.folders && scan.folders.game;
      if (game && game.cached) {
        usageBody.append(h("p", { class: "muted" }, "Размер папки игры взят из прошлого подсчёта: с тех пор в ней ничего "
          + "не добавилось и не удалилось. «Пересчитать» обходит её заново."));
      }
    }

    // ---------------------------------------------------------------- Папки

    const foldersBody = h("div");

    async function openFolder(row) {
      const answer = await api.post("/api/maintenance/open", { what: row.id });
      if (answer && answer.preview) {
        ctx.toast(`Режим просмотра: открылась бы папка ${answer.would_open}`, "info");
      }
    }

    function renderFolders() {
      foldersBody.replaceChildren(ui.table({
        caption: "Папки лаунчера",
        columns: [
          { key: "label", label: "Папка", render: (r) => h("div", { class: "st-folder" },
            h("span", { class: "st-folder__name" }, r.label), h("span", { class: "muted" }, r.hint)) },
          { key: "path", label: "Путь", render: (r) => (r.path
            ? h("span", { class: "mono st-path", title: r.path }, fmt.path(r.path, 56)) : h("span", { class: "dim" }, "не выбрана")) },
          { key: "bytes", label: "Размер", align: "right", nowrap: true, sortable: true,
            sortValue: (r) => (Number.isFinite(r.bytes) ? r.bytes : -1),
            render: (r) => (!r.exists ? h("span", { class: "dim" }, "нет папки")
              : Number.isFinite(r.bytes) ? ui.num(fmt.bytes(r.bytes)) : null) },
          { key: "files", label: "Файлов", align: "right", nowrap: true,
            render: (r) => (r.exists && Number.isFinite(r.files) ? fmt.int(r.files) : null) },
          { key: "open", label: "", align: "right", render: (r) => ui.iconButton({
            icon: "folder-open", label: `Открыть: ${r.label}`, size: "s", disabled: !r.exists,
            onClick: () => openFolder(r) }) },
        ],
        rows: info.folders,
      }));
    }

    // ---------------------------------------------------------------- Очистка

    const cleanupJob = jobBar();
    const cleanupButtons = [];

    async function cleanup(kind) {
      const query = kind === "captures" ? { kind, days: captureDays } : { kind };
      const plan = await api.get("/api/maintenance/cleanup", query);
      if (!plan.count) {
        ctx.toast(`${plan.title}: удалять нечего.`, "info");
        return;
      }
      const items = plan.items.slice(0, 30).map((item) => `${item.name} — ${fmt.bytes(item.bytes)}`);
      if (plan.count > items.length) {
        items.push(`… и ещё ${plan.count - items.length}`);
      }
      const cost = plan.cost
        ? `\n\nСледующий запуск заново переведёт шейдеры и соберёт конвейеры: это минуты (${plan.cost}).` : "";
      const yes = await ctx.confirm({
        title: `${plan.title}: удалить ${planWhat(plan)}?`,
        danger: true,
        text: `Освободится ${fmt.bytes(plan.bytes)} в ${plan.folder}. Удаление необратимо.${cost}`,
        items,
        confirmLabel: `Удалить ${fmt.bytes(plan.bytes)}`,
      });
      if (!yes) {
        return;
      }
      const answer = await api.post("/api/maintenance/cleanup", { plan: plan.plan, confirm: true });
      cleanupButtons.forEach((btn) => btn.setDisabled(true));
      try {
        ended(await cleanupJob.follow(answer.job));
      } finally {
        cleanupButtons.forEach((btn) => btn.setDisabled(false));
      }
      await rescan(false);
    }

    const cleanupCards = CLEANUP_CARDS.map((entry) => {
      const btn = ui.button({
        label: entry.danger ? "Очистить кэш шейдеров" : "Посмотреть и очистить",
        icon: entry.danger ? "trash" : "search", kind: entry.danger ? "danger" : "secondary",
        onClick: () => cleanup(entry.kind),
      });
      cleanupButtons.push(btn);
      let extra = null;
      if (entry.kind === "captures") {
        extra = ui.field({
          label: "Старше", stack: false,
          control: ui.select({
            ariaLabel: "Старше скольких дней", value: captureDays,
            options: [{ value: 7, label: "7 дней" }, { value: 30, label: "30 дней" }, { value: 90, label: "90 дней" },
              { value: 365, label: "года" }],
            onChange: (next) => {
              captureDays = next;
            },
          }),
        });
      }
      return ui.card({ title: entry.title, icon: entry.icon, tone: entry.danger ? "bad" : null,
        footer: ui.row(btn) }, h("p", { class: "st-text" }, entry.text), extra);
    });

    // ---------------------------------------------------------------- layout

    el.append(
      ui.section({ title: "Диски", description: "Все несъёмные диски этого ПК и что лаунчер на них держит." }, disksBody),
      ui.section({ title: "Что занимает место" }, usageCard),
      ui.section({ title: "Папки", description: "Открываются в Проводнике. Пути задаются на странице «Настройки».",
        actions: ui.button({ label: "Настройки", icon: "settings", size: "s", kind: "ghost",
          onClick: () => ctx.go("settings") }) },
        ui.card({ flush: true }, foldersBody)),
      ui.section({ title: "Очистка", description: "Каждая очистка сначала показывает, что уйдёт и сколько места "
        + "освободится. Сохранения и папку игры эта страница не трогает." },
      cleanupJob, ui.grid({ min: "17rem" }, ...cleanupCards)),
    );

    function renderAll() {
      renderDisks();
      renderUsage();
      renderFolders();
    }

    renderAll();
    if (info.running && info.running.state === "running") {
      if (info.running.name === "storage-scan") {
        followScan(info.running.id);
      } else {
        cleanupJob.follow(info.running.id).then((job) => ended(job, true)).then(reload);
      }
    } else if (!info.scan) {
      rescan(false).catch((err) => ctx.toast(err.message, "bad"));
    }
    ctx.on("changed", (change) => {
      if (change && change.module === "maintenance" && !scanJob.busy()) {
        reload();
      }
    });
    return () => {};
  },
};
