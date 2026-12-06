// VICTORA Engine Launcher — page "Журналы" (owner: TOOLS).
// The runs' logs the start script writes into %LOCALAPPDATA%\Leonida\logs (play-*.log), newest first, each with the
// verdict of its run when this launcher started it; the end of a log with its last error line; and the line of the
// last error of this session's output. Read only: nothing is deleted here (old logs: page «Хранилище»).
// Backend: backend/maintenance.py, GET /api/maintenance/logs, /logs/tail, /logs/last-error, POST /api/maintenance/open.

const TAIL_CHOICES = [200, 1000, 5000];

export default {
  id: "logs",
  title: "Журналы",
  icon: "list",
  order: 65,

  async mount(el, ctx) {
    const { ui, fmt, api } = ctx;
    const { h } = ui;
    let list = null;
    let chosen = null;
    let count = TAIL_CHOICES[0];
    let onlyErrors = false;

    const openFolderBtn = ui.button({ label: "Открыть папку", icon: "folder", onClick: () => open({ what: "logs" }) });
    const reloadBtn = ui.button({ label: "Обновить", icon: "refresh", kind: "primary", onClick: () => loadList() });
    el.append(ui.pageHeader({
      title: "Журналы",
      subtitle: "Журналы запусков, которые пишет скрипт запуска: что было на старте, чем закончилась игра и где "
        + "случилась ошибка.",
      actions: ui.row(openFolderBtn, reloadBtn),
    }));
    const lastErrorBox = h("div");
    const listBox = h("div", {}, ui.skeleton({ height: "8rem" }));
    const viewer = ui.logView({ lines: [], empty: "Выберите журнал в списке.", max: 6000 });
    const viewerHead = h("div", { class: "lg-head" });
    const viewerCard = ui.card({ title: "Содержимое", icon: "file" }, viewerHead, viewer);
    el.append(lastErrorBox, h("div", { class: "grid lg-two" }, listBox, viewerCard));

    async function open(body) {
      const answer = await api.post("/api/maintenance/open", body);
      if (answer.preview) {
        ctx.toast(`Режим просмотра: открылось бы ${answer.would_open}`, "info");
      }
    }

    async function loadLastError() {
      try {
        const found = await api.get("/api/maintenance/logs/last-error", null, { signal: ctx.signal });
        lastErrorBox.replaceChildren(found && found.line ? ui.banner({ kind: "bad",
          title: found.source === "output" ? "Последняя ошибка в выводе лаунчера" : "Последняя ошибка прошлого запуска",
          text: h("span", { class: "mono selectable" }, found.line) }) : "");
      } catch (err) {
        if (!err.aborted) {
          lastErrorBox.replaceChildren();
        }
      }
    }

    async function loadList() {
      try {
        list = await api.get("/api/maintenance/logs", null, { signal: ctx.signal });
      } catch (err) {
        if (!err.aborted) {
          listBox.replaceChildren(ui.banner({ kind: "bad", title: "Список журналов не получен", text: err.message }));
        }
        return;
      }
      renderList();
      loadLastError();
      if (!chosen && list.logs.length) {
        show(list.logs[0].id);
      }
    }

    function renderList() {
      const card = ui.card({
        title: "Запуски", icon: "list",
        subtitle: `${fmt.path(list.folder, 60)} · хранится ${list.kept} последних (скрипт удаляет старые сам)`,
      }, list.exists ? ui.table({
        dense: true, empty: "Журналов пока нет: они появятся после первого запуска.",
        onRowClick: (row) => show(row.id),
        columns: [
          { key: "name", label: "Журнал", mono: true, render: (r) => h("span", { class: r.id === chosen ? "lg-on" : "" },
            r.name, r.kept ? " · kept" : "") },
          { key: "modified", label: "Когда", render: (r) => fmt.date(r.modified) },
          { key: "bytes", label: "Размер", align: "right", render: (r) => fmt.bytes(r.bytes) },
          { key: "run", label: "Итог", render: (r) => (r.run ? ui.chip({ label: r.run.verdict_text || r.run.verdict || "—",
            tone: r.run.tone || null }) : "") },
        ],
        rows: list.logs,
      }) : ui.emptyState({ compact: true, icon: "folder", title: "Папки журналов ещё нет",
        text: "Она появится после первого запуска игры." }));
      listBox.replaceChildren(card);
    }

    async function show(id) {
      chosen = id;
      if (list) {
        renderList();
      }
      let tail;
      try {
        tail = await api.get("/api/maintenance/logs/tail", { id, lines: String(count) }, { signal: ctx.signal });
      } catch (err) {
        if (!err.aborted) {
          ctx.toast(err.message, "bad");
        }
        return;
      }
      if (chosen !== id) {
        return;
      }
      const lines = onlyErrors
        ? tail.lines.filter((line) => /\b(error|fatal|panic|failed|exception|warn(ing)?)\b|ошибк/i.test(line))
        : tail.lines;
      viewer.setLines(lines);
      viewerHead.replaceChildren(ui.row(
        h("strong", { class: "mono" }, tail.name),
        h("span", { class: "muted" }, `${fmt.date(tail.modified)} · ${fmt.bytes(tail.bytes)}`
          + (tail.partial ? ` · последние ${fmt.count(tail.lines.length, "строка", "строки", "строк")}` : "")),
        ui.segmented({ ariaLabel: "Сколько строк", size: "s", value: String(count),
          options: TAIL_CHOICES.map((n) => ({ value: String(n), label: String(n) })),
          onChange: (next) => {
            count = Number(next);
            show(id);
          } }),
        ui.toggle({ label: "Только ошибки и предупреждения", checked: onlyErrors, onChange: (on) => {
          onlyErrors = on;
          show(id);
        } }),
        ui.button({ label: "Открыть в редакторе", icon: "external", size: "s", kind: "ghost",
          onClick: () => open({ what: "log", id }) }),
      ), tail.error_line ? ui.banner({ kind: "bad", title: "Последняя ошибка в журнале",
        text: h("span", { class: "mono selectable" }, tail.error_line) }) : null);
    }

    let timer = null;
    ctx.on("run", () => {
      // A start that ended has written its log: the list grows.
      clearTimeout(timer);
      timer = setTimeout(() => loadList(), 1500);
    });
    await loadList();
    return () => clearTimeout(timer);
  },
};
