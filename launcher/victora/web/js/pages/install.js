// VICTORA Engine Launcher — page "Установка" (owner: INSTALL).
// The game folder (checked for game_scarlett_master.exe and against the package manifest by names and sizes), the
// data folder (-Data: shader and pipeline caches, saves), the runtime's builds, every folder a start uses with its
// drive's free room, the owner's Play-VIctory.cmd compared with the RTX-optimized profile, and a search of the
// drives (one level under each root, never a walk of a disk). Backend: backend/install.py, GET /api/install/overview,
// POST detect, use, cache-sizes, old-cache, move-data; folders are chosen with /api/appearance/pick-folder.

export default {
  id: "install",
  title: "Установка",
  icon: "package",
  order: 14,

  async mount(el, ctx) {
    const { ui, fmt, api } = ctx;
    const { h } = ui;
    let info = null;
    let sizes = null;

    const detectBtn = ui.button({ label: "Найти на дисках", icon: "search", kind: "primary", onClick: detect });
    el.append(ui.pageHeader({
      title: "Установка",
      subtitle: "Где лежит игра, куда пишутся кэши и сохранения, какой сборкой рантайма она запускается — "
        + "и что мешает запуску, если что-то не так.",
      actions: detectBtn,
    }));
    const statusBox = h("div", { class: "stack" });
    const detectBox = h("div");
    const gameBox = h("div");
    const dataBox = h("div");
    const buildsBox = h("div");
    const ownerBox = h("div");
    const foldersBox = h("div");
    const loading = ui.skeleton({ height: "10rem" });
    el.append(statusBox, detectBox, h("div", { class: "grid in-two" }, gameBox, dataBox), ownerBox, buildsBox,
      foldersBox, loading);

    async function load() {
      try {
        info = await api.get("/api/install/overview", null, { signal: ctx.signal });
      } catch (err) {
        if (!err.aborted) {
          statusBox.replaceChildren(ui.banner({ kind: "bad", title: "Сведения об установке не получены",
            text: err.message }));
        }
        return;
      }
      loading.remove();
      render();
    }

    // ---------------------------------------------------------------- a job, followed with a bar

    function jobBar() {
      const bar = ui.progress({ size: "s" });
      const root = h("div", { class: "in-job", hidden: true }, bar);
      root.follow = (id) => {
        root.hidden = false;
        bar.set({ label: "Запуск…", value: null, text: "" });
        return ctx.trackJob(id, (job) => {
          const share = Number.isFinite(job.done) && Number.isFinite(job.total) && job.total > 0
            ? job.done / job.total : null;
          bar.set({ label: job.text || job.title || "Выполняется…", value: share,
            text: share !== null ? fmt.share(share) : "" });
        }).then((job) => {
          root.hidden = true;
          if (job.state !== "done") {
            ctx.toast(job.state === "cancelled" ? "Отменено." : (job.error || "Не удалось."),
              job.state === "cancelled" ? "info" : "bad");
          }
          return job;
        });
      };
      return root;
    }
    const sizesJob = jobBar();
    const moveJob = jobBar();

    // ---------------------------------------------------------------- the verdict

    function renderStatus() {
      const parts = [];
      if (info.problems.length) {
        parts.push(ui.banner({ kind: "bad", title: "Запуск невозможен",
          text: h("ul", { class: "in-list" }, info.problems.map((text) => h("li", {}, text))) }));
      } else {
        parts.push(ui.banner({ kind: "ok", title: "Установка в порядке",
          text: `Игра найдена, папка данных доступна. Профиль: ${info.profile.name || "—"}.`,
          actions: ui.button({ label: "К запуску", icon: "play", size: "s", onClick: () => ctx.go("home") }) }));
      }
      if (info.warnings.length) {
        parts.push(ui.banner({ kind: "warn", title: "Обратите внимание",
          text: h("ul", { class: "in-list" }, info.warnings.map((text) => h("li", {}, text))) }));
      }
      const format = info.format;
      if (format && format.error) {
        parts.push(ui.banner({ kind: "warn", title: "Формат настроек", text: format.error }));
      } else if (format && format.backup) {
        parts.push(ui.banner({ kind: "info", title: `Настройки переведены в формат ${format.format}`,
          text: `Прежние файлы скопированы в ${format.backup}. ${fmt.list(format.done || [])}` }));
      }
      if (info.game_running) {
        parts.push(ui.banner({ kind: "info", title: "Игра запущена",
          text: "Папку данных нельзя сменить или перенести, пока игра работает." }));
      }
      statusBox.replaceChildren(...parts);
    }

    // ---------------------------------------------------------------- the game folder

    async function pick(what) {
      const answer = await api.post("/api/appearance/pick-folder", { what });
      if (answer.chosen) {
        ctx.toast(what === "game_dir" ? "Папка игры сохранена." : "Папка данных сохранена.", "ok");
      }
      await load();
    }

    async function openFolder(what) {
      const answer = await api.post("/api/maintenance/open", { what });
      if (answer.preview) {
        ctx.toast(`Режим просмотра: открылась бы ${answer.would_open}`, "info");
      }
    }

    function renderGame() {
      const game = info.game;
      const version = game.version;
      const rows = [
        ["Папка", game.path ? h("span", { class: "mono selectable" }, game.path) : "не выбрана"],
        ["Исполняемый файл", game.ok ? ui.chip({ label: `${game.exe} есть`, tone: "ok", icon: "check" })
          : ui.chip({ label: `нет ${game.exe}`, tone: "bad", icon: "x" })],
      ];
      if (version) {
        rows.push(["Версия пакета", h("span", {}, version.verdict),
          version.matched ? null : fmt.list([
            version.missing.length ? `нет: ${version.missing.slice(0, 3).join(", ")}${version.missing_count > 3 ? "…" : ""}` : null,
            version.wrong_size.length ? `другой размер: ${version.wrong_size.slice(0, 3).join(", ")}` : null])]);
      } else if (game.ok) {
        rows.push(["Версия пакета", "манифеста пакета (game/xbox-*.json) в этой копии нет: сверять не с чем"]);
      }
      if (game.identity_version) {
        rows.push(["Версия в MicrosoftGame.Config", game.identity_version]);
      }
      if (game.disk) {
        rows.push(["Диск", `${game.disk.drive} — свободно ${fmt.num(game.disk.free_gb, 1)} ГБ из `
          + `${fmt.num(game.disk.total_gb, 0)} ГБ`]);
      }
      gameBox.replaceChildren(ui.card({
        title: "Папка игры", icon: "folder", tone: game.ok ? null : "bad",
        subtitle: "Папка копии игры для Xbox Series, где лежит game_scarlett_master.exe. Лаунчер только читает её.",
        footer: ui.row(
          ui.button({ label: "Выбрать…", icon: "folder", size: "s", disabled: !info.can_pick,
            title: info.can_pick ? null : "В режиме просмотра окно выбора не открывается",
            onClick: () => pick("game_dir") }),
          game.ok ? ui.button({ label: "Открыть", icon: "external", size: "s", kind: "ghost",
            onClick: () => openFolder("game") }) : null),
      }, game.problem ? ui.banner({ kind: "bad", text: game.problem }) : null, ui.kv(rows)));
    }

    // ---------------------------------------------------------------- the data folder

    async function moveData() {
      const yes = await ctx.confirm({
        title: "Перенести папку данных?",
        text: `Кэш шейдеров, конвейеры и сохранения из ${info.data.path} переедут в папку, которую вы выберете `
          + "(пустую или новую). На другом диске файлы копируются и сверяются, а старая папка переименовывается "
          + "в «.old-<время>» рядом с собой — ничего не удаляется. Игра в это время должна быть закрыта.",
        confirmLabel: "Выбрать новую папку",
      });
      if (!yes) {
        return;
      }
      const answer = await api.post("/api/install/move-data", { confirm: true });
      if (!answer.chosen) {
        return;
      }
      const job = await moveJob.follow(answer.job);
      if (job.state === "done") {
        const result = job.result || {};
        ctx.toast(result.old_kept ? `Перенесено в ${result.moved_to}. Старая папка: ${result.old_kept}`
          : `Перенесено в ${result.moved_to}.`, "ok");
      }
      await load();
    }

    function renderData() {
      const data = info.data;
      const rows = [
        ["Папка", h("span", { class: "mono selectable" }, data.path),
          data.set ? null : "по умолчанию скрипта запуска (своя не выбрана)"],
        ["Кэш шейдеров и конвейеров", h("span", { class: "mono" }, "cache-2"), "LEONIDA_CACHE_DIR"],
        ["Сохранения", h("span", { class: "mono" }, "data"), "LEONIDA_DATA_DIR"],
      ];
      if (data.disk) {
        rows.push(["Диск", `${data.disk.drive} — свободно ${fmt.num(data.disk.free_gb, 1)} ГБ из `
          + `${fmt.num(data.disk.total_gb, 0)} ГБ`]);
      }
      const busy = info.game_running;
      dataBox.replaceChildren(ui.card({
        title: "Папка данных (-Data)", icon: "save", tone: data.problem ? "bad" : null,
        subtitle: "Сюда рантайм пишет переведённые шейдеры, собранные конвейеры (PSO) и сохранения.",
        footer: ui.row(
          ui.button({ label: "Выбрать…", icon: "folder", size: "s", disabled: !info.can_pick || busy,
            onClick: () => pick("data_dir") }),
          ui.button({ label: "Перенести…", icon: "swap", size: "s", kind: "ghost", disabled: !info.can_pick || busy,
            onClick: moveData }),
          ui.button({ label: "Открыть", icon: "external", size: "s", kind: "ghost", onClick: () => openFolder("data") })),
      }, data.problem ? ui.banner({ kind: "bad", text: data.problem }) : null, ui.kv(rows), moveJob));
    }

    // ---------------------------------------------------------------- the builds

    function renderBuilds() {
      const b = info.builds;
      const row = (id, label) => ({ id, label, ...b[id] });
      const inUse = info.build_in_use;
      buildsBox.replaceChildren(ui.card({
        title: "Сборки рантайма (leonida.exe)", icon: "package",
        subtitle: "play — для игры (без лишних проверок), diag — с диагностикой. Выбор сборки — на странице «Графика»; "
          + "профиль «RTX-оптимизированный» всегда запускает play, как Play-VIctory.cmd.",
      }, ui.table({
        dense: true,
        columns: [
          { key: "label", label: "Сборка", render: (r) => ui.row(h("strong", {}, r.label),
            inUse === r.id ? ui.chip({ label: "используется", tone: "accent" }) : null) },
          { key: "exe", label: "Файл", render: (r) => (r.exe ? ui.chip({ label: "есть", tone: "ok" })
            : ui.chip({ label: "нет", tone: inUse === r.id ? "bad" : null })) },
          { key: "size_mb", label: "Размер", align: "right", render: (r) => (r.exe ? `${fmt.num(r.size_mb, 1)} МБ` : "—") },
          { key: "built_at", label: "Собрана", render: (r) => (r.built_at ? fmt.date(r.built_at * 1000) : "—") },
          { key: "features", label: "Возможности", mono: true, render: (r) => r.features || "—" },
        ],
        rows: [row("play", "play"), row("diag", "diag")],
      }), ui.kv([
        ["DLSS SDK (nvngx_dlss.dll)", b.dlss_sdk ? "есть" : "нет: DLSS в сборке будет недоступен"],
        ["Streamline (генерация кадров DLSS)", b.streamline ? "есть" : "нет"],
        ["D3D12 Agility (D3D12Core.dll)", b.agility ? "есть рядом со сборкой" : "нет (нужен только в Windows 10)"],
      ])));
    }

    // ---------------------------------------------------------------- Play-VIctory.cmd

    async function useReference() {
      await api.post("/api/config/profile", { id: "rtx3060-next" });
      ctx.toast("Профиль «RTX-оптимизированный» выбран.", "ok");
      await load();
    }

    function renderOwner() {
      const owner = info.owner;
      if (!owner || !owner.found) {
        ownerBox.replaceChildren();
        return;
      }
      const body = [ui.kv([["Файл", h("span", { class: "mono selectable" }, owner.path)]])];
      if (owner.error) {
        body.push(ui.banner({ kind: "warn", text: `Сравнить не удалось: ${owner.error}.` }));
      } else if (owner.same) {
        body.push(ui.banner({ kind: "ok", title: "Совпадает",
          text: "Профиль «RTX-оптимизированный» запускает scripts\\play-d3d12.ps1 с теми же ключами, что и этот файл." }));
      } else {
        body.push(ui.banner({ kind: "warn", title: "Есть отличия",
          text: "Ключи, которые профиль передаёт не так, как Play-VIctory.cmd:" }), ui.table({
          dense: true,
          columns: [
            { key: "switch", label: "Ключ", mono: true },
            { key: "owner", label: "Play-VIctory.cmd", mono: true, render: (r) => showValue(r.owner) },
            { key: "launcher", label: "Лаунчер", mono: true, render: (r) => showValue(r.launcher) },
          ],
          rows: owner.differences,
        }));
      }
      const selected = info.profile.id === "rtx3060-next";
      ownerBox.replaceChildren(ui.card({
        title: "Ваш запуск: Play-VIctory.cmd", icon: "terminal",
        subtitle: "Найден рядом с папкой игры. Лаунчер сравнивает его с командой профиля «RTX-оптимизированный».",
        actions: selected ? ui.chip({ label: "профиль выбран", tone: "ok", icon: "check" })
          : ui.button({ label: "Выбрать этот профиль", icon: "check", size: "s", onClick: useReference }),
      }, ...body));
    }

    function showValue(value) {
      if (value === true) {
        return "(ключ)";
      }
      return value === null || value === undefined ? "—" : String(value);
    }

    // ---------------------------------------------------------------- folders

    async function countSizes() {
      const answer = await api.post("/api/install/cache-sizes", {});
      const job = await sizesJob.follow(answer.job);
      if (job.state === "done") {
        sizes = job.result || {};
        renderFolders();
      }
    }

    async function oldCache() {
      const yes = await ctx.confirm({
        title: "Убрать старый кэш в карантин?",
        text: "Папка cache\\ — кэш рендерера до его смены; рантайм читает только cache-2\\. Она будет перенесена в "
          + "cache-quarantine\\ (не удалена): потом её можно удалить на странице «Хранилище».",
        confirmLabel: "Перенести",
      });
      if (!yes) {
        return;
      }
      const answer = await api.post("/api/install/old-cache", { confirm: true });
      if (answer.job) {
        await sizesJob.follow(answer.job);
      } else if (answer.preview) {
        ctx.toast("Режим просмотра: ничего не перенесено.", "info");
      }
      await load();
    }

    function sizeOf(id) {
      const found = sizes && sizes[id];
      if (!sizes) {
        return "—";
      }
      return found ? `${fmt.num(found.gb, 1)} ГБ · ${fmt.count(found.files, "файл", "файла", "файлов")}` : "нет";
    }

    function renderFolders() {
      const oldExists = info.folders.some((f) => f.id === "old_cache" && f.exists);
      const kindText = { nvme: "NVMe", ssd: "SSD", hdd: "HDD" };
      foldersBox.replaceChildren(ui.card({
        title: "Папки запуска", icon: "folder",
        subtitle: "Кэш драйвера NVIDIA лаунчер только показывает: он общий для всех игр и чистится самим драйвером.",
        actions: ui.row(
          ui.button({ label: "Посчитать размеры", icon: "chart", size: "s", onClick: countSizes }),
          oldExists ? ui.button({ label: "Убрать старый кэш", icon: "archive", size: "s", kind: "ghost",
            disabled: info.game_running, onClick: oldCache }) : null),
      }, sizesJob, ui.table({
        dense: true,
        columns: [
          { key: "label", label: "Что", render: (r) => h("div", {}, h("strong", {}, r.label),
            h("div", { class: "muted in-note" }, r.note)) },
          { key: "path", label: "Путь", mono: true, render: (r) => h("span", { class: "selectable" }, fmt.path(r.path, 56)) },
          { key: "drive", label: "Диск", render: (r) => fmt.list([r.drive, kindText[r.kind] || null]) || "—" },
          { key: "free_gb", label: "Свободно", align: "right",
            render: (r) => (Number.isFinite(r.free_gb) ? `${fmt.num(r.free_gb, 1)} ГБ` : "—") },
          { key: "size", label: "Занято", align: "right",
            render: (r) => (["cache", "pipelines", "old_cache", "quarantine", "saves"].includes(r.id) ? sizeOf(r.id) : "") },
          { key: "open", label: "", render: (r) => (r.exists ? ui.button({ label: "Открыть", icon: "external",
            size: "s", kind: "ghost", onClick: () => openFolder(r.open) }) : h("span", { class: "muted" }, "нет")) },
        ],
        rows: info.folders,
      })));
    }

    // ---------------------------------------------------------------- detection

    async function detect() {
      const found = await api.post("/api/install/detect", {});
      renderDetected(found);
    }

    async function use(what, index) {
      info = await api.post("/api/install/use", { what, index });
      ctx.toast(what === "game_dir" ? "Папка игры выбрана." : "Папка данных выбрана.", "ok");
      render();
    }

    function renderDetected(found) {
      if (!found) {
        detectBox.replaceChildren();
        return;
      }
      const gameRows = found.game_dir.map((g, index) => ({ ...g, index }));
      const dataRows = found.data_dir.map((d, index) => ({ ...d, index }));
      const current = (path, what) => (info && (what === "game_dir" ? info.game.path : info.data.path) || "")
        .toLowerCase() === String(path).toLowerCase();
      detectBox.replaceChildren(ui.card({
        title: "Найдено на дисках", icon: "search",
        subtitle: "Корни дисков просмотрены на один уровень (папки со словами gta, leonida, victory, vice), "
          + "XboxGames, переменные VICTORY_GAME_DIR и LEONIDA_GAME_DIR. Диски целиком не обходятся.",
      }, h("h3", { class: "in-h" }, "Папки игры"), ui.table({
        dense: true, empty: "Папки с game_scarlett_master.exe не нашлось: выберите её вручную.",
        columns: [
          { key: "path", label: "Путь", mono: true },
          { key: "source", label: "Где найдена" },
          { key: "exe", label: "Исполняемый файл", render: (r) => (r.exe ? ui.chip({ label: "есть", tone: "ok" })
            : ui.chip({ label: "нет", tone: "bad" })) },
          { key: "use", label: "", render: (r) => (current(r.path, "game_dir") ? ui.chip({ label: "выбрана" })
            : r.exe ? ui.button({ label: "Использовать", size: "s", onClick: () => use("game_dir", r.index) }) : null) },
        ],
        rows: gameRows,
      }), h("h3", { class: "in-h" }, "Папки данных"), ui.table({
        dense: true, empty: "Папок данных не нашлось.",
        columns: [
          { key: "path", label: "Путь", mono: true },
          { key: "source", label: "Где найдена" },
          { key: "cache", label: "Содержимое", render: (r) => fmt.list([r.cache ? "кэш (cache-2)" : null,
            r.saves ? "сохранения (data)" : null]) || (r.exists ? "пусто" : "ещё не создана") },
          { key: "use", label: "", render: (r) => (current(r.path, "data_dir") ? ui.chip({ label: "выбрана" })
            : ui.button({ label: "Использовать", size: "s", disabled: info && info.game_running,
              onClick: () => use("data_dir", r.index) })) },
        ],
        rows: dataRows,
      })));
    }

    function render() {
      renderStatus();
      renderGame();
      renderData();
      renderOwner();
      renderBuilds();
      renderFolders();
      renderDetected(info.detected);
    }

    // The folders, the profile and the builds change from other pages too: read again, once per burst of changes.
    let reloadTimer = null;
    ctx.on("changed", (data) => {
      const module = data && data.module;
      if (module && !["install", "config", "appearance", "maintenance"].includes(module)) {
        return;
      }
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => load(), 400);
    });
    await load();
    return () => clearTimeout(reloadTimer);
  },
};
