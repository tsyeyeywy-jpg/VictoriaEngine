// VICTORA Engine Launcher — page "Сохранения" (owner: LIBRARY).
// The D3D12 runtime's save containers under the data folder, as tools/leonida_saves.py reads them (backend/library.py):
// the containers with size, date, version and what their bytes are; a backup of one or all (a ZIP in save-backups),
// restore from a backup (the current saves are backed up first), a copy under a new name, delete (moved to
// save-backups\deleted, never erased), export and import of one blob through the PC's own file dialog, and a
// read-only view of a blob's bytes. Every change is refused while the game runs (or this launcher prepares its
// shaders), and the page says so and greys it.

const STATUS = {
  packed: { label: "упаковано", tone: "info" },
  plain: { label: "открытый ASAV", tone: "ok" },
  broken: { label: "повреждено", tone: "bad" },
  unknown: { label: "формат не известен", tone: null },
};

const BACKUP_KIND = {
  "before-restore": { label: "перед восстановлением", tone: "info" },
  "before-import": { label: "перед импортом", tone: "info" },
  manual: { label: "вручную", tone: null },
};

const FIELD_NAMES = {
  version: "Версия ASAV",
  asav_kind: "Вид",
  mode: "Режим",
  payload_offset: "Начало тела",
  time: "Время (как записано)",
  title: "Заголовок",
  slot: "Слот",
};

export default {
  id: "saves",
  title: "Сохранения",
  icon: "save",
  order: 50,
  mount(el, ctx) {
    const { ui, fmt, api } = ctx;
    const { h } = ui;
    let data = null;
    // "running": the saves may not be changed now (library's busy: the game, or the shader preparation); "reason":
    // why ("prepare" is the shader preparation of this launcher, anything else a running game).
    const busyOf = (s) => Boolean(s && (s.busy !== undefined ? s.busy : s.game_running));
    let running = busyOf((ctx.state() || {}).library);
    let reason = ((ctx.state() || {}).library || {}).running_reason || null;
    const whyNot = () => (reason === "prepare" ? "Идёт подготовка шейдеров" : "Игра запущена");

    const mono = (text) => h("span", { class: "mono selectable" }, text);
    const nameOf = (c) => c.display || c.name || c.folder;

    function kindLabel(blob) {
      if (!blob.present) {
        return "файла нет";
      }
      if (blob.kind === "asav") {
        return blob.packed ? "ASAV, упакован" : "ASAV, открытый";
      }
      if (blob.kind === "text") {
        return "текст";
      }
      return blob.packed ? "упакован" : "формат не известен";
    }

    async function openFolder(what) {
      const answer = await api.post("/api/library/saves/open", { what });
      if (answer && answer.preview) {
        ctx.toast(`Режим просмотра: открылась бы папка ${answer.would_open}`, "info");
      }
    }

    // ---- actions

    async function backup(id) {
      const answer = await api.post("/api/library/saves/backup", id ? { id } : {});
      await ctx.trackJob(answer.job);
      await load();
    }

    async function restore(b) {
      const names = b.containers.map((c) => c.name);
      const ok = await ctx.confirm({
        title: "Восстановить из резервной копии?",
        text: `Копия «${b.name}» от ${fmt.date(b.modified)}. Такие же сохранения, что есть сейчас, будут заменены `
          + "сохранениями из неё; остальные останутся как есть.\n\nПеред этим все текущие сохранения будут скопированы "
          + "в save-backups (копия before-restore), так что восстановление можно отменить таким же способом.",
        items: names,
        danger: true,
        confirmLabel: "Восстановить",
        icon: "history",
      });
      if (!ok) {
        return;
      }
      const answer = await api.post("/api/library/saves/restore", { name: b.name, confirm: true });
      const job = await ctx.trackJob(answer.job);
      if (job.state === "done" && job.result && job.result.before) {
        ctx.toast(`Сохранения до восстановления лежат в ${job.result.before}`, "info", { timeout: 8000 });
      }
      await load();
    }

    async function remove(c) {
      const ok = await ctx.confirm({
        title: `Удалить сохранение «${nameOf(c)}»?`,
        text: "Его папка будет перемещена в save-backups\\deleted: ничего не стирается, и её можно вернуть вручную.",
        items: [c.folder],
        danger: true,
        confirmLabel: "Удалить",
        icon: "trash",
      });
      if (!ok) {
        return;
      }
      const answer = await api.post("/api/library/saves/delete", { id: c.id, confirm: true });
      ctx.toast(`«${answer.name}» перемещено в ${answer.moved_to}`, "ok");
      await load();
    }

    async function duplicateDialog(c) {
      const base = String(c.name || c.folder).split("/").pop().replace(/[^A-Za-z0-9_.-]+/g, "_");
      const input = ui.input({ value: `${base}_copy`.slice(0, 200), mono: true, block: true, maxLength: 256 });
      const errorHost = h("div");
      let dialog = null;
      const create = async () => {
        errorHost.replaceChildren();
        try {
          const answer = await api.post("/api/library/saves/duplicate", { id: c.id, name: input.getValue().trim() });
          ctx.toast(`Копия «${answer.name}» создана`, "ok");
          return true;
        } catch (err) {
          errorHost.replaceChildren(ui.banner({ kind: "bad", text: err.message }));
          return false;
        }
      };
      dialog = ui.modal({
        title: `Копия «${nameOf(c)}»`,
        icon: "copy",
        body: [
          h("p", {}, "Копия получит свою папку и манифест с новым именем. Исходное сохранение не меняется."),
          ui.field({ label: "Имя копии", hint: "Латинские буквы, цифры, «_», «.» и «-»; без пробелов, «/» и «..».",
            control: input, stack: true }),
          errorHost,
        ],
        actions: [
          { label: "Отмена", kind: "ghost", value: false },
          { label: "Создать копию", kind: "primary", icon: "copy", value: true, onClick: create },
        ],
      });
      dialog.el.classList.add("page-saves-dialog");
      input.control.addEventListener("keydown", async (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          if (await create()) {
            dialog.close(true);
          }
        }
      });
      const opened = dialog.open();
      input.control.focus();
      input.control.select();
      if (await opened) {
        await load();
      }
    }

    async function exportBlob(c, b) {
      const answer = await api.post("/api/library/saves/export", { id: c.id, index: b.index });
      if (!answer.cancelled) {
        ctx.toast(`Блок «${b.name}» сохранён: ${answer.saved}`, "ok", { timeout: 8000 });
      }
    }

    async function importBlob(c, b, details) {
      const ok = await ctx.confirm({
        title: `Заменить блок «${b.name}»?`,
        text: `Сначала лаунчер сделает резервную копию «${nameOf(c)}», затем запишет выбранный файл новой версией `
          + `v${(c.highest || c.version || 0) + 1}; старая версия останется рядом.\n\nБлок-заголовок не меняется. `
          + "Если размер нового блока другой, заголовок с ним не совпадёт и игра может отвергнуть сохранение.",
        danger: true,
        confirmLabel: "Выбрать файл…",
        icon: "upload",
      });
      if (!ok) {
        return;
      }
      const answer = await api.post("/api/library/saves/import", { id: c.id, index: b.index, confirm: true });
      if (answer.cancelled) {
        return;
      }
      ctx.toast(`Записано как v${answer.version}. Копия до замены: ${answer.backup}`, "ok", { timeout: 8000 });
      if (answer.size_changed) {
        ctx.toast("Размер блока изменился, а заголовок сохранения прежний: игра может его не принять.", "warn",
          { timeout: 10000 });
      }
      if (details) {
        details.close(true);
      }
      await load();
    }

    async function viewBlob(c, b) {
      const view = await api.get("/api/library/saves/blob", { id: c.id, index: b.index });
      const fields = Object.entries(view.fields || {}).filter(([key]) => FIELD_NAMES[key])
        .map(([key, value]) => [FIELD_NAMES[key], value === null || value === undefined || value === "" ? null
          : (key === "title" || key === "slot" ? mono(String(value)) : String(value))]);
      const body = [
        ui.banner({ kind: view.packed ? "warn" : "info", title: view.packed ? "Упаковано: только просмотр" : "Только просмотр",
          text: view.explanation }),
        ui.kv([
          ["Размер", fmt.bytes(view.size)],
          ["Энтропия", `${fmt.num(view.payload_entropy ?? view.entropy, 2)} из 8 бит на байт`,
            view.whole ? null : "по первым 64 МБ"],
          ...fields,
        ]),
        h("h3", { class: "saves-dialog__h" }, view.size > 4096 ? "Первые 4 КБ" : "Байты"),
        h("pre", { class: "saves-dialog__hex selectable", tabindex: "0", "aria-label": "Байты блока" }, view.hexdump),
      ];
      if (view.strings && view.strings.length) {
        body.push(h("h3", { class: "saves-dialog__h" }, `Строки (${view.strings.length})`));
        body.push(h("pre", { class: "saves-dialog__hex saves-dialog__strings selectable", tabindex: "0" },
          view.strings.join("\n")));
      }
      const dialog = ui.modal({
        title: `${view.container}: ${view.blob}`,
        icon: "file-text",
        size: "xl",
        body,
        actions: [{ label: "Закрыть", kind: "primary", value: true, autofocus: true }],
      });
      dialog.el.classList.add("page-saves-dialog");
      await dialog.open();
    }

    function openDetails(c) {
      let dialog = null;
      const blobs = c.blobs.map((b) => ui.card({
        tile: true,
        title: b.name,
        subtitle: `${fmt.bytes(b.size)} · ${kindLabel(b)}`,
        icon: b.packed ? "lock" : "file",
        tone: b.present ? null : "bad",
        actions: h("div", { class: "row" },
          ui.button({ label: "Байты", icon: "eye", kind: "ghost", size: "s", disabled: !b.present,
            onClick: () => viewBlob(c, b) }),
          ui.button({ label: "Экспорт…", icon: "download", size: "s", disabled: running || !b.present,
            title: running ? whyNot() : "Сохранить копию блока в файл", onClick: () => exportBlob(c, b) }),
          ui.button({ label: "Импорт…", icon: "upload", size: "s", disabled: running || !b.present || !c.version,
            title: running ? whyNot() : "Заменить блок своим файлом (с резервной копией)",
            onClick: () => importBlob(c, b, dialog) })),
      },
      b.entropy !== null && b.entropy !== undefined
        ? h("p", { class: "muted" }, `Энтропия ${fmt.num(b.payload_entropy ?? b.entropy, 2)} из 8 бит на байт `
          + "(по первому мегабайту): " + (b.packed ? "сжато или зашифровано." : "не похоже на сжатое.")) : null));
      const status = STATUS[c.status] || STATUS.unknown;
      dialog = ui.modal({
        title: nameOf(c),
        icon: "save",
        size: "l",
        body: [
          ui.kv([
            ["Имя контейнера", c.name ? mono(c.name) : null],
            ["Отображаемое имя", c.display && c.display !== c.name ? c.display : null,
              c.display && c.display !== c.name ? null : "совпадает с именем"],
            ["Папка", mono(c.folder)],
            ["Пользователь и конфигурация", mono(`${c.user} / ${c.config}`)],
            ["Версия", c.version ? `v${c.version}` : null, c.highest && c.highest !== c.version
              ? `есть и v${c.highest}: она не читается или не дописана` : null],
            ["Размер", fmt.bytes(c.size)],
            ["Изменено", c.modified ? `${fmt.date(c.modified)} (${fmt.ago(c.modified)})` : null],
            ["Состояние", h("span", {}, ui.badge(status.label, status.tone), " ", c.note)],
          ]),
          running ? ui.banner({ kind: "warn", text: reason === "prepare"
            ? "Идёт подготовка шейдеров: экспорт и импорт вернутся, когда она закончится."
            : "Игра запущена: экспорт и импорт вернутся, когда она закроется." })
            : null,
          h("h3", { class: "saves-dialog__h" }, `Блоки (${c.blobs.length})`),
          blobs.length ? h("div", { class: "stack saves-dialog__blobs" }, blobs)
            : ui.emptyState({ compact: true, icon: "file", text: "В манифесте нет ни одного блока." }),
        ],
        actions: [{ label: "Закрыть", kind: "primary", value: true, autofocus: true }],
      });
      dialog.el.classList.add("page-saves-dialog");
      return dialog.open();
    }

    // ---- the page

    const backupAll = ui.button({ label: "Резервная копия всех", icon: "archive", kind: "primary",
      onClick: () => backup("") });
    el.append(ui.pageHeader({
      title: "Сохранения",
      subtitle: "Сохранения игры в папке данных: резервные копии, восстановление и копии под другим именем. Ничего "
        + "не стирается: удалённое уходит в save-backups\\deleted.",
      actions: [ui.button({ label: "Открыть папку копий", icon: "folder-open", onClick: () => openFolder("backups") }),
        backupAll],
    }));
    const runningHost = h("div", { class: "saves-running" });
    const statCount = ui.stat({ label: "Сохранений", icon: "save", why: "Список ещё не прочитан" });
    const statSize = ui.stat({ label: "Занимают", icon: "hard-drive", why: "Список ещё не прочитан" });
    const statNewest = ui.stat({ label: "Последнее изменение", icon: "clock", why: "Список ещё не прочитан" });
    const statBackups = ui.stat({ label: "Резервных копий", icon: "archive", why: "Список ещё не прочитан" });
    const savesHost = h("div", {}, ui.skeleton({ height: "10rem" }));
    const backupsHost = h("div", {}, ui.skeleton({ lines: 3 }));
    const deletedNote = h("p", { class: "saves-deleted muted", hidden: true });
    const pathsHost = h("div");

    const savesTable = ui.table({
      caption: "Сохранения",
      sort: { key: "modified", dir: "desc" },
      onRowClick: (c) => openDetails(c),
      columns: [
        { key: "name", label: "Сохранение", sortable: true, sortValue: (c) => nameOf(c).toLowerCase(),
          render: (c) => h("div", { class: "saves-name" },
            h("span", { class: "saves-name__title" }, nameOf(c)),
            h("span", { class: "saves-name__sub mono" }, c.name && c.display && c.display !== c.name ? c.name
              : c.folder)) },
        { key: "size", label: "Размер", align: "right", nowrap: true, sortable: true, render: (c) => fmt.bytes(c.size) },
        { key: "modified", label: "Изменено", nowrap: true, sortable: true, sortValue: (c) => c.modified || 0,
          render: (c) => (c.modified ? h("span", { title: fmt.ago(c.modified) }, fmt.date(c.modified)) : null) },
        { key: "version", label: "Версия", nowrap: true, mono: true, sortable: true, sortValue: (c) => c.version || 0,
          render: (c) => (c.version ? `v${c.version}` : null) },
        { key: "status", label: "Формат", sortable: true, render: (c) => {
          const status = STATUS[c.status] || STATUS.unknown;
          return h("span", { title: c.note }, ui.badge(status.label, status.tone));
        } },
        { key: "actions", label: "", align: "right", render: (c) => h("div", { class: "table__actions" },
          ui.iconButton({ icon: "eye", label: "Подробнее и блоки", onClick: () => openDetails(c) }),
          ui.iconButton({ icon: "archive", label: running ? `Резервная копия: ${whyNot().toLowerCase()}`
            : "Резервная копия этого сохранения", disabled: running, onClick: () => backup(c.id) }),
          ui.iconButton({ icon: "copy", label: running ? `Дублировать: ${whyNot().toLowerCase()}`
            : "Дублировать под новым именем", disabled: running || !c.version, onClick: () => duplicateDialog(c) }),
          ui.iconButton({ icon: "trash", label: running ? `Удалить: ${whyNot().toLowerCase()}`
            : "Удалить (в save-backups\\deleted)", kind: "danger", disabled: running, onClick: () => remove(c) })) },
      ],
    });

    const backupsTable = ui.table({
      caption: "Резервные копии",
      sort: { key: "modified", dir: "desc" },
      columns: [
        { key: "name", label: "Файл", mono: true, sortable: true },
        { key: "modified", label: "Записана", nowrap: true, sortable: true,
          render: (b) => h("span", { title: fmt.ago(b.modified) }, fmt.date(b.modified)) },
        { key: "size", label: "Размер", align: "right", nowrap: true, sortable: true, render: (b) => fmt.bytes(b.size) },
        { key: "containers", label: "Что внутри", sortValue: (b) => b.containers.length, sortable: true,
          render: (b) => {
            if (b.error) {
              return h("span", { class: "text-bad" }, b.error);
            }
            const names = b.containers.map((c) => c.name);
            const shown = names.slice(0, 3);
            return h("span", { title: names.join(", ") }, names.length > 3
              ? `${shown.join(", ")} и ещё ${names.length - 3}` : fmt.list(shown));
          } },
        { key: "kind", label: "Когда", render: (b) => {
          const kind = BACKUP_KIND[b.kind] || BACKUP_KIND.manual;
          return ui.badge(kind.label, kind.tone);
        } },
        { key: "restore", label: "", align: "right", render: (b) => ui.button({
          label: "Восстановить", icon: "history", size: "s", disabled: running || Boolean(b.error) || !b.containers.length,
          title: running ? whyNot() : b.error || `Вернуть сохранения из ${b.name}`, onClick: () => restore(b) }) },
      ],
    });

    el.append(
      runningHost,
      ui.grid({ min: "13rem", class: "saves-stats" }, statCount, statSize, statNewest, statBackups),
      ui.section({
        title: "Сохранения",
        description: "Упакованные (сжатые или зашифрованные) сохранения лаунчер не раскодирует и не правит; "
          + "копирование, восстановление и экспорт работают с любыми. Строка открывает блоки сохранения.",
        actions: [
          ui.iconButton({ icon: "refresh", label: "Перечитать сохранения", onClick: () => load() }),
          ui.button({ label: "Папка сохранений", icon: "folder", kind: "ghost", size: "s",
            onClick: () => openFolder("saves") }),
        ],
      }, ui.card({ flush: true, class: "saves-card" }, savesHost)),
      ui.section({
        title: "Резервные копии",
        description: "ZIP-архивы в save-backups. Восстановление сначала копирует текущие сохранения.",
      }, ui.card({ flush: true, class: "saves-card" }, backupsHost), deletedNote),
      pathsHost,
    );

    function renderRunning() {
      runningHost.replaceChildren(...(running ? [ui.banner({
        kind: "warn",
        title: whyNot(),
        text: reason === "prepare"
          ? "Пока лаунчер готовит шейдеры, сохранения не меняются: резервная копия, восстановление, дублирование, "
            + "удаление, экспорт и импорт недоступны. Кнопки вернутся сами, когда подготовка закончится."
          : "Пока она работает, сохранения не меняются: резервная копия, восстановление, дублирование, удаление, "
            + "экспорт и импорт недоступны. Закройте игру — кнопки вернутся сами.",
      })] : []));
      backupAll.setDisabled(running || !(data && data.containers.length));
      backupAll.title = running ? whyNot() : "";
    }

    function render() {
      renderRunning();
      const containers = data.containers;
      const broken = containers.filter((c) => c.status === "broken").length;
      statCount.set({ value: containers.length, why: null,
        hint: broken ? `из них повреждено: ${broken}` : (containers.length
          ? "контейнеров в папке данных" : "игра ещё не сохранялась") });
      const [sizeValue, sizeUnit] = fmt.bytes(data.total_size).split(" ");
      statSize.set({ value: containers.length ? sizeValue : null, unit: sizeUnit, why: "Сохранений нет" });
      statNewest.set({ value: data.newest ? fmt.date(data.newest) : null, hint: data.newest ? fmt.ago(data.newest) : null,
        why: "Сохранений нет" });
      const backupsSize = data.backups.reduce((sum, b) => sum + (b.size || 0), 0);
      statBackups.set({ value: data.backups.length, why: null,
        hint: data.backups.length ? `всего ${fmt.bytes(backupsSize)}` : "копий ещё не делали" });

      if (!containers.length) {
        savesHost.replaceChildren(ui.emptyState({
          icon: "save",
          title: "Сохранений пока нет",
          text: `Они появятся в ${data.root} после первого сохранения в игре.`,
        }));
      } else {
        savesTable.setRows(containers);
        if (savesTable.parentNode !== savesHost) {
          savesHost.replaceChildren(savesTable);
        }
      }
      if (!data.backups.length) {
        backupsHost.replaceChildren(ui.emptyState({
          icon: "archive",
          compact: true,
          title: "Резервных копий нет",
          text: containers.length ? "«Резервная копия всех» запишет ZIP со всеми сохранениями в save-backups."
            : "Копировать пока нечего.",
        }));
      } else {
        backupsTable.setRows(data.backups);
        if (backupsTable.parentNode !== backupsHost) {
          backupsHost.replaceChildren(backupsTable);
        }
      }
      deletedNote.hidden = !data.deleted;
      deletedNote.textContent = data.deleted
        ? `В save-backups\\deleted ${fmt.count(data.deleted, "удалённое сохранение", "удалённых сохранения",
          "удалённых сохранений")}. Чтобы вернуть одно, переместите его папку обратно и уберите из имени дату в начале.`
        : "";
      pathsHost.replaceChildren(ui.section({ title: "Где лежат" }, ui.card({},
        ui.kv([
          ["Папка данных", mono(data.data_dir), "задаётся в настройках лаунчера, общих со старым лаунчером Leonida"],
          ["Сохранения", mono(data.root), data.root_exists ? null : "папки ещё нет"],
          ["Резервные копии", mono(data.backups_dir)],
        ], { stack: true }))));
    }

    async function load() {
      try {
        data = await api.get("/api/library/saves/list", null, { signal: ctx.signal });
      } catch (err) {
        if (err.aborted) {
          return;
        }
        if (!data) {
          savesHost.replaceChildren(ui.banner({ kind: "bad", title: "Сохранения не прочитаны", text: err.message,
            actions: ui.button({ label: "Повторить", icon: "refresh", size: "s", onClick: () => load() }) }));
          backupsHost.replaceChildren();
          return;
        }
        throw err;
      }
      running = busyOf(data);
      reason = data.running_reason || null;
      render();
    }

    /** `next`: the library's answer of whether the saves may be changed ({busy, game_running, running_reason}). */
    function setRunning(next) {
      const busy = busyOf(next);
      const why = (next && next.running_reason) || null;
      if (busy === running && why === reason) {
        return;
      }
      running = busy;
      reason = why;
      if (data) {
        render();
      } else {
        renderRunning();
      }
    }

    const askStatus = () => api.get("/api/library/status", null, { signal: ctx.signal }).then(setRunning, () => {});
    ctx.on("state", (state) => setRunning(state && state.library));
    ctx.on("run", (run) => {
      if (run && run.busy) {
        setRunning({ busy: true, running_reason: run.kind === "prepare" ? "prepare" : "runner" });
      } else {
        askStatus();
      }
    });
    // A game started elsewhere (the first launcher, a script, leonida.exe itself) sends no event: the library looks
    // at its status file and the process list.
    ctx.every(4000, askStatus);

    renderRunning();
    load();
    return () => {};
  },
};
