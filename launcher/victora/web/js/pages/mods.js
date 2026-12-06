// VICTORA Engine Launcher — page "Моды" (owner: LIBRARY).
// The mods folder's mods/<folder>/mod.json as tools/leonida_mods.py reads them (backend/library.py): a card per mod
// with its switch, the conflicts between enabled mods, the manifests that do not read, a check of the files the
// manifests name, and the two guides served by the launcher (docs/lua-modding.md, docs/modding.md) in a dialog.
// What the D3D12 runtime does with a mod is said as it is: leonida.exe runs the Lua scripts; model swaps and the
// camera section are the format of the gta6rt runtime and are not applied by leonida.exe.

const KIND_ICON = { lua: "code", swaps: "swap", camera: "eye" };

/** Inline Markdown of the guides as nodes: `code`, **strong**, [text](link) shown as its text. Never HTML. */
function inline(h, text) {
  const out = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  let m = re.exec(text);
  while (m) {
    if (m.index > last) {
      out.push(text.slice(last, m.index));
    }
    if (m[1] !== undefined) {
      out.push(h("code", { class: "mods-doc__code" }, m[1]));
    } else if (m[2] !== undefined) {
      out.push(h("strong", {}, m[2]));
    } else {
      out.push(h("span", { class: "mods-doc__ref", title: m[4] }, m[3]));
    }
    last = re.lastIndex;
    m = re.exec(text);
  }
  if (last < text.length) {
    out.push(text.slice(last));
  }
  return out;
}

function docTable(h, rows) {
  const cells = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  const body = rows.filter((line) => !/^\s*\|(\s*:?-{2,}:?\s*\|)+\s*$/.test(line)).map(cells);
  const [head = [], ...rest] = body;
  return h("div", { class: "table-wrap mods-doc__table" },
    h("table", { class: "table table--dense" },
      h("thead", {}, h("tr", {}, head.map((c) => h("th", { scope: "col" }, inline(h, c))))),
      h("tbody", {}, rest.map((r) => h("tr", {}, r.map((c) => h("td", {}, inline(h, c))))))));
}

/** A guide's Markdown as nodes (headings, paragraphs, lists, code blocks, tables): text is always text. */
function renderDoc(h, text) {
  const root = h("div", { class: "mods-doc selectable" });
  const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
  let para = [];
  let list = null;
  const flush = () => {
    if (para.length) {
      root.append(h("p", { class: "mods-doc__p" }, inline(h, para.join(" "))));
      para = [];
    }
  };
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      flush();
      list = null;
      const code = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        code.push(lines[i]);
        i += 1;
      }
      i += 1;
      root.append(h("pre", { class: "mods-doc__pre" }, code.join("\n")));
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      list = null;
      const level = heading[1].length <= 1 ? 3 : heading[1].length === 2 ? 4 : 5;
      root.append(h(`h${level}`, { class: "mods-doc__h" }, inline(h, heading[2])));
      i += 1;
      continue;
    }
    if (/^\s*\|/.test(line)) {
      flush();
      list = null;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) {
        rows.push(lines[i]);
        i += 1;
      }
      root.append(docTable(h, rows));
      continue;
    }
    const item = /^\s*([-*]|\d+\.)\s+(.*)$/.exec(line);
    if (item && !(list && /^\s{4,}/.test(line))) {
      flush();
      const ordered = /\d/.test(item[1]);
      if (!list || list.ordered !== ordered) {
        list = { el: h(ordered ? "ol" : "ul", { class: ["mods-doc__list", ordered && "is-ordered"] }), ordered };
        root.append(list.el);
      }
      list.last = h("li", {}, inline(h, item[2]));
      list.el.append(list.last);
      i += 1;
      continue;
    }
    if (!line.trim()) {
      flush();
      list = null;
      i += 1;
      continue;
    }
    if (list && /^\s+\S/.test(line)) {
      list.last.append(" ", ...inline(h, line.trim()));
      i += 1;
      continue;
    }
    list = null;
    para.push(line.trim());
    i += 1;
  }
  flush();
  return root;
}

export default {
  id: "mods",
  title: "Моды",
  icon: "puzzle",
  order: 40,
  mount(el, ctx) {
    const { ui, fmt, api } = ctx;
    const { h } = ui;
    let data = null;
    let filter = "all";
    let query = "";
    let check = null;

    const mono = (text) => h("span", { class: "mono selectable" }, text);

    async function openFolder(folder) {
      const answer = await api.post("/api/library/mods/open", folder ? { folder } : {});
      if (answer && answer.preview) {
        ctx.toast(`Режим просмотра: открылась бы папка ${answer.would_open}`, "info");
      }
    }

    async function openGuide(doc) {
      const guide = await api.get("/api/library/mods/guide", { doc });
      const dialog = ui.modal({
        title: guide.title,
        icon: "book",
        size: "xl",
        body: [
          h("p", { class: "muted" }, `Файл ${guide.file} из папки проекта. Документация проекта ведётся на английском.`),
          renderDoc(h, guide.text),
        ],
        actions: [{ label: "Закрыть", kind: "primary", value: true, autofocus: true }],
      });
      dialog.el.classList.add("page-mods-dialog");
      await dialog.open();
    }

    const checkButton = ui.button({
      label: "Проверить моды",
      icon: "shield-check",
      kind: "primary",
      onClick: async () => {
        check = await api.get("/api/library/mods/check");
        await load();
      },
    });
    const header = ui.pageHeader({
      title: "Моды",
      subtitle: "Моды из папки модов: включайте и выключайте их до запуска. Рантайм читает mod.json, когда игра "
        + "стартует.",
      actions: [
        ui.button({ label: "Открыть папку модов", icon: "folder-open", onClick: () => openFolder("") }),
        checkButton,
      ],
    });

    const bannerHost = h("div", { class: "mods-banners" });
    const statTotal = ui.stat({ label: "Установлено", icon: "package", why: "Список ещё не прочитан" });
    const statOn = ui.stat({ label: "Включено", icon: "check-circle", why: "Список ещё не прочитан" });
    const statLua = ui.stat({ label: "Lua-моды включены", icon: "code", why: "Список ещё не прочитан" });
    const statSwaps = ui.stat({ label: "Замены моделей", icon: "swap", why: "Список ещё не прочитан" });
    const listHost = h("div", { class: "mods-list" }, ui.skeleton({ height: "12rem" }));
    const filterSeg = ui.segmented({
      size: "s",
      ariaLabel: "Какие моды показать",
      value: filter,
      options: [{ value: "all", label: "Все" }, { value: "on", label: "Включённые" }, { value: "off", label: "Выключенные" }],
      onChange: (value) => {
        filter = value;
        renderList();
      },
    });
    const search = ui.input({
      placeholder: "Поиск по названию или папке",
      icon: "search",
      ariaLabel: "Поиск модов",
      onInput: (value) => {
        query = value.trim().toLowerCase();
        renderList();
      },
    });
    const tools = h("div", { class: "mods-tools" }, filterSeg, search);
    const infoHost = h("div");

    el.append(
      header,
      bannerHost,
      ui.grid({ min: "13rem", class: "mods-stats" }, statTotal, statOn, statLua, statSwaps),
      ui.section({
        title: "Установленные моды",
        actions: ui.iconButton({ icon: "refresh", label: "Перечитать папку модов", onClick: () => load() }),
      }, tools, listHost),
      infoHost,
    );

    // ---- one mod

    function notesOf(mod) {
      const notes = [];
      if (mod.script && mod.script.problem) {
        notes.push({ tone: mod.enabled ? "bad" : "warn", text: mod.script.problem });
      }
      for (const pair of (data.conflicts || [])) {
        if (pair.winner === mod.folder) {
          notes.push({ tone: "warn", text: `Перекрывает «${pair.overrides_name}»: модель ${pair.model}.` });
        } else if (pair.overrides === mod.folder) {
          notes.push({ tone: "warn", text: `Перекрыт модом «${pair.winner_name}»: модель ${pair.model}.` });
        }
      }
      for (const pair of (data.camera_conflicts || [])) {
        if (pair.winner === mod.folder) {
          notes.push({ tone: "warn", text: `Камера перекрывает «${pair.overrides_name}».` });
        } else if (pair.overrides === mod.folder) {
          notes.push({ tone: "warn", text: `Камеру перекрывает «${pair.winner_name}».` });
        }
      }
      for (const warning of mod.warnings) {
        notes.push({ tone: "warn", text: warning });
      }
      if (!mod.script && (mod.swap_count || mod.camera)) {
        notes.push({ tone: "info", text: "Замены моделей и камеру читает только рантайм gta6rt; leonida.exe выполняет "
          + "из модов лишь Lua-скрипты." });
      }
      return notes;
    }

    function chipsOf(mod) {
      const chips = [];
      if (mod.script) {
        chips.push(ui.chip({ label: `Lua: ${mod.script.path || "?"}`, icon: "code",
          tone: mod.script.problem ? "bad" : "info", title: "Скрипт, который рантайм запустит" }));
      }
      if (mod.swap_count) {
        chips.push(ui.chip({ label: `Замены моделей: ${mod.swap_count}`, icon: "swap" }));
      }
      if (mod.camera) {
        chips.push(ui.chip({ label: mod.camera.view_mode === "first_person" ? "Камера: от первого лица"
          : "Камера: как в игре", icon: "eye" }));
      }
      if (mod.game_version) {
        chips.push(ui.chip({ label: `Игра ${mod.game_version}`, title: "Версия игры, для которой сделан мод" }));
      }
      if (mod.version) {
        chips.push(ui.chip({ label: `Версия ${mod.version}` }));
      }
      if (mod.author) {
        chips.push(ui.chip({ label: mod.author, icon: "user", title: "Автор" }));
      }
      return chips;
    }

    async function setEnabled(mod, on) {
      const answer = await api.post("/api/library/mods/enable", { folder: mod.folder, enabled: on });
      ctx.toast(`${answer.mod.name}: ${answer.mod.enabled ? "включён" : "выключен"}`, "ok", { timeout: 2500 });
      await load({ keepFocus: mod.folder });
    }

    function modCard(mod) {
      const toggle = ui.toggle({
        checked: mod.enabled,
        ariaLabel: `Мод «${mod.name}»`,
        onChange: (on) => setEnabled(mod, on),
      });
      const notes = notesOf(mod);
      const bad = notes.some((n) => n.tone === "bad");
      const warn = notes.some((n) => n.tone === "warn");
      const card = ui.card({
        title: mod.name,
        subtitle: mod.folder,
        icon: KIND_ICON[mod.kinds[0]] || "puzzle",
        tone: bad ? "bad" : warn ? "warn" : null,
        class: "mods-card",
        actions: toggle,
        footer: h("div", { class: "mods-card__foot" },
          h("span", { class: "mods-card__state", "data-on": mod.enabled ? "true" : "false" },
            mod.enabled ? "Включён" : "Выключен"),
          ui.button({ label: "Подробнее", icon: "chevron-right", kind: "ghost", size: "s",
            onClick: () => openDetails(mod) })),
      },
      mod.description ? h("p", { class: "mods-card__desc" }, mod.description) : null,
      h("div", { class: "mods-card__chips" }, chipsOf(mod)),
      notes.length ? h("ul", { class: "mods-card__notes" }, notes.map((n) => h("li", { "data-tone": n.tone },
        ctx.icon(n.tone === "info" ? "info" : "alert"), h("span", {}, n.text)))) : null);
      card.dataset.folder = mod.folder;
      card.dataset.enabled = mod.enabled ? "true" : "false";
      card.toggle = toggle;
      return card;
    }

    function openDetails(mod) {
      const body = [];
      if (mod.description) {
        body.push(h("p", {}, mod.description));
      }
      body.push(ui.kv([
        ["Папка", mono(mod.folder)],
        ["Манифест", mono(mod.manifest)],
        ["Состояние", mod.enabled ? "включён" : "выключен"],
        ["Версия игры", mod.game_version, mod.game_version ? null : "в mod.json не указана"],
        ["Версия мода", mod.version],
        ["Автор", mod.author],
      ]));
      if (mod.script) {
        body.push(h("h3", { class: "mods-detail__h" }, "Lua-скрипт"));
        body.push(ui.kv([
          ["Файл", mono(mod.script.path || "—")],
          ["Размер", mod.script.exists ? fmt.bytes(mod.script.size) : null, mod.script.exists ? null : "файла нет"],
          ["Проверка", mod.script.problem || "в порядке: файл есть, не пуст, не больше 1 МБ"],
        ]));
      }
      if (mod.swaps.length) {
        body.push(h("h3", { class: "mods-detail__h" }, "Замены моделей"));
        body.push(h("p", { class: "muted" }, "Когда игра просит модель «Из», она получает «В». Применяет их только "
          + "рантайм gta6rt, и то после того, как найден адрес поиска архетипа (docs/modding.md)."));
        body.push(ui.table({
          dense: true,
          columns: [
            { key: "from", label: "Из", mono: true },
            { key: "to", label: "В", mono: true },
            { key: "from_hash", label: "Хеш «из»", mono: true, nowrap: true },
            { key: "overrides", label: "Перекрывает", render: (s) => (s.overrides ? s.overrides : null) },
          ],
          rows: mod.swaps,
        }));
      }
      if (mod.camera) {
        body.push(h("h3", { class: "mods-detail__h" }, "Камера"));
        body.push(ui.kv([
          ["Вид", mod.camera.view_mode === "first_person" ? "от первого лица" : "как в игре"],
          ["Значение режима", String(mod.camera.first_person_value)],
          ["Контексты", mod.camera.contexts.length ? mod.camera.contexts.join(", ") : "все"],
          ["Перекрывает", mod.camera.overrides],
        ]));
      }
      const notes = notesOf(mod);
      if (notes.length) {
        body.push(h("h3", { class: "mods-detail__h" }, "Замечания"));
        body.push(h("ul", { class: "mods-detail__notes" }, notes.map((n) => h("li", { "data-tone": n.tone }, n.text))));
      }
      const dialog = ui.modal({
        title: mod.name,
        icon: KIND_ICON[mod.kinds[0]] || "puzzle",
        size: "l",
        body,
        actions: [
          { label: "Открыть папку мода", icon: "folder-open", onClick: async () => {
            await openFolder(mod.folder);
            return false;
          } },
          { label: "Закрыть", kind: "primary", value: true, autofocus: true },
        ],
      });
      dialog.el.classList.add("page-mods-dialog");
      return dialog.open();
    }

    // ---- the page's parts

    function renderBanners() {
      const parts = [];
      const state = ctx.state() || {};
      const library = state.library || {};
      if (library.game_running) {
        parts.push(ui.banner({ kind: "info", title: "Игра запущена",
          text: "Изменения вступят в силу при следующем запуске. Lua-моды можно перечитать и в игре: F4, Mods, "
            + "Reload Lua mods." }));
      } else if (library.running_reason === "prepare") {
        parts.push(ui.banner({ kind: "info", title: "Идёт подготовка шейдеров",
          text: "Игра ещё не запущена: изменения модов вступят в силу, когда она запустится." }));
      }
      if (!data.runtime_reads_this && !data.passed_as_env) {
        parts.push(ui.banner({ kind: "warn", title: "Рантайм не видит эту папку",
          text: (data.runtime_folder
            ? `Без переменной LEONIDA_MODS leonida.exe берёт моды из ${data.runtime_folder}, а не из ${data.folder}.`
            : `Без переменной LEONIDA_MODS leonida.exe ищет папку mods рядом с собой и выше; ${data.folder} он `
              + "не найдёт.")
            + (data.exists ? " Лаунчер не может передать этот путь игре: в нём есть «;»." : " Папки ещё нет: "
              + "когда она появится, лаунчер передаст её игре сам.") }));
      }
      if (data.errors.length) {
        parts.push(ui.banner({ kind: "bad",
          title: `${fmt.count(data.errors.length, "манифест не прочитан", "манифеста не прочитаны",
            "манифестов не прочитано")}: рантайм пропустит эти моды`,
          text: h("ul", { class: "mods-banner-list" }, data.errors.map((e) => h("li", {},
            e.folder ? h("strong", {}, `${e.folder}: `) : null, e.text))) }));
      }
      const pairs = [
        ...data.conflicts.map((p) => `«${p.winner_name}» перекрывает «${p.overrides_name}»: оба меняют модель `
          + `${p.model}.`),
        ...data.camera_conflicts.map((p) => `«${p.winner_name}» перекрывает «${p.overrides_name}»: оба задают камеру.`),
      ];
      if (pairs.length) {
        parts.push(ui.banner({ kind: "warn",
          title: `Конфликт включённых модов: ${fmt.count(pairs.length, "пара", "пары", "пар")}`,
          text: h("div", {}, h("ul", { class: "mods-banner-list" }, pairs.map((t) => h("li", {}, t))),
            h("p", { class: "muted" }, "Моды загружаются в порядке имён папок, действует последний. Выключите "
              + "один мод пары, чтобы было ясно, что сработает.")) }));
      }
      if (check) {
        const when = fmt.time(check.checked_at);
        if (check.ok) {
          parts.push(ui.banner({ kind: "ok", title: "Моды в порядке",
            text: `Проверено ${fmt.count(check.checked, "мод", "мода", "модов")} в ${when}: манифесты читаются, `
              + "скрипты на месте, конфликтов нет.", onClose: () => {
              check = null;
            } }));
        } else {
          parts.push(ui.banner({ kind: check.bad ? "bad" : "warn",
            title: `Проверка в ${when}: ${fmt.count(check.problems.length, "замечание", "замечания", "замечаний")}`,
            text: h("ul", { class: "mods-banner-list" }, check.problems.map((p) => h("li", { "data-tone": p.level },
              p.folder ? h("strong", {}, `${p.folder}: `) : null, p.text))),
            onClose: () => {
              check = null;
            } }));
        }
      }
      bannerHost.replaceChildren(...parts);
    }

    function renderStats() {
      const c = data.counts;
      statTotal.set({ value: c.total, hint: c.broken ? `и ${fmt.count(c.broken, "папка", "папки", "папок")} с `
        + "ошибкой в mod.json" : "папок с mod.json", why: null });
      statOn.set({ value: c.enabled, hint: c.total ? `из ${c.total}` : "модов нет", why: null,
        tone: c.enabled ? "accent" : null });
      statLua.set({ value: c.lua_enabled, hint: c.lua ? `из ${fmt.count(c.lua, "Lua-мода", "Lua-модов", "Lua-модов")}; `
        + "их запускает leonida.exe" : "Lua-модов нет", why: null });
      statSwaps.set({ value: c.swaps_active, hint: "действуют только в gta6rt", why: null });
    }

    function visibleMods() {
      return data.mods.filter((mod) => (filter === "all" || (filter === "on") === mod.enabled)
        && (!query || mod.name.toLowerCase().includes(query) || mod.folder.toLowerCase().includes(query)
          || (mod.description || "").toLowerCase().includes(query)));
    }

    function renderList(keepFocus) {
      tools.hidden = !data.mods.length;
      if (!data.mods.length) {
        listHost.replaceChildren(ui.card({}, ui.emptyState({
          icon: "puzzle",
          title: data.errors.length ? "Ни один мод не прочитан" : "Модов пока нет",
          text: `Мод — это папка с файлом mod.json в ${data.folder}: mods\\<имя>\\mod.json, рядом его main.lua.`,
          action: ui.button({ label: "Руководство по Lua-модам", icon: "book", onClick: () => openGuide("lua") }),
        })));
        return;
      }
      const shown = visibleMods();
      if (!shown.length) {
        listHost.replaceChildren(ui.card({}, ui.emptyState({ compact: true, icon: "filter", title: "Ничего не найдено",
          text: "Под этот фильтр и поиск не подходит ни один мод." })));
        return;
      }
      const cards = shown.map(modCard);
      listHost.replaceChildren(ui.grid({ min: "22rem" }, cards));
      if (keepFocus) {
        const card = cards.find((c) => c.dataset.folder === keepFocus);
        if (card && card.toggle) {
          (card.toggle.control || card.toggle).focus({ preventScroll: true });
        }
      }
    }

    function renderInfo() {
      infoHost.replaceChildren(ui.section({ title: "Как устроены моды" },
        ui.grid({ min: "24rem" },
          ui.card({ title: "Папка и файлы", icon: "folder" },
            ui.kv([
              ["Папка модов", mono(data.folder), data.exists ? null : "её ещё нет: «Открыть папку модов» создаст её"],
              ["Её читает leonida.exe", data.runtime_reads_this || data.passed_as_env ? "да" : "нет",
                data.passed_as_env ? "лаунчер передаёт её при запуске: LEONIDA_MODS"
                  : (data.runtime_reads_this ? null : "без LEONIDA_MODS он берёт другую папку")],
            ], { stack: true }),
            h("pre", { class: "mods-sample", "aria-label": "Пример mod.json" },
              "mods\\my_mod\\\n  mod.json   {\"name\": \"My mod\", \"enabled\": true, \"script\": \"main.lua\"}\n"
              + "  main.lua")),
          ui.card({ title: "Что делает рантайм", icon: "info" },
            h("p", { class: "mods-info__p" }, "leonida.exe запускает Lua-скрипты включённых модов в песочнице: "
              + "события кадра и клавиш, оверлей, страницы в меню F4, проверенные чтение и запись памяти игры. "
              + "Ничего сетевого в API нет."),
            h("p", { class: "mods-info__p" }, "Замены моделей (archetype_swaps) и камеру читает рантайм gta6rt; "
              + "замены там действуют, когда найден адрес поиска архетипа для этой версии игры."),
            h("p", { class: "mods-info__p muted" }, "Lua-моды собраны и проверены тестами, но в запущенной игре ещё "
              + "не опробованы (docs/lua-modding.md)."),
            h("div", { class: "row" },
              ui.button({ label: "Руководство по Lua-модам", icon: "book", onClick: () => openGuide("lua") }),
              ui.button({ label: "Формат mod.json", icon: "file-text", kind: "ghost", onClick: () => openGuide("format") }))))));
    }

    async function load({ keepFocus } = {}) {
      try {
        data = await api.get("/api/library/mods/list", null, { signal: ctx.signal });
      } catch (err) {
        if (err.aborted) {
          return;
        }
        if (!data) {
          listHost.replaceChildren(ui.banner({ kind: "bad", title: "Список модов не прочитан", text: err.message,
            actions: ui.button({ label: "Повторить", icon: "refresh", size: "s", onClick: () => load() }) }));
          return;
        }
        throw err;
      }
      renderBanners();
      renderStats();
      renderList(keepFocus);
      renderInfo();
    }

    const runningKey = (state) => {
      const library = (state && state.library) || {};
      return `${Boolean(library.game_running)}|${library.running_reason || ""}`;
    };
    let runningBefore = runningKey(ctx.state());
    ctx.on("state", (state) => {
      const running = runningKey(state);
      if (data && running !== runningBefore) {
        runningBefore = running;
        renderBanners();
      }
    });

    load();
    return () => {};
  },
};
