// VICTORA Engine Launcher — page "Настройки" (owner: SETTINGS).
// The folders of the game, its data and the mods (the core's launcher.json, shared with the first launcher: set only
// through the system's folder dialog, a path never goes from the page to the server), the launcher's look (accent,
// background, motion, interface scale) with a live preview, its behaviour, and its language. The backend is
// backend/appearance.py: GET /api/appearance/prefs and /folders, POST set, reset, pick-picture, forget-picture,
// pick-folder, reset-folder, open-folder.

const FOLDER_TEXT = {
  game_dir: {
    title: "Папка игры",
    hint: (exe) => `Папка вашей копии игры для Xbox Series: в ней лежит ${exe}. Лаунчер только читает её.`,
    pick: "Выбрать папку игры",
  },
  data_dir: {
    title: "Папка данных",
    hint: () => "Кэш шейдеров и конвейеров, сохранения и файл настроек самой игры. По умолчанию — папка скрипта "
      + "запуска в %LOCALAPPDATA%\\Leonida\\d3d12.",
    pick: "Выбрать папку данных",
  },
  mods_dir: {
    title: "Папка модов",
    hint: () => "Папки модов, в каждой — файл mod.json. По умолчанию — папка mods в репозитории.",
    pick: "Выбрать папку модов",
  },
};

const SCALE_LABEL = (value) => `${Math.round(value * 100)} %`;

/**
 * The colours of every accent, read from tokens.css itself: the tokens live on <html data-accent>, so each accent is
 * put there for a moment (no paint happens in between) with transitions off, and put back.
 */
function accentColours(ids) {
  const root = document.documentElement;
  const accent = root.dataset.accent;
  const motion = root.dataset.motion;
  const read = () => getComputedStyle(root);
  const colours = {};
  root.dataset.motion = "off";
  read().getPropertyValue("--t-1");
  try {
    for (const id of ids) {
      root.dataset.accent = id;
      const style = read();
      colours[id] = ["--grad-a-rgb", "--grad-b-rgb", "--grad-c-rgb"].map((name) => style.getPropertyValue(name).trim());
    }
  } finally {
    if (accent) {
      root.dataset.accent = accent;
    } else {
      delete root.dataset.accent;
    }
    read().getPropertyValue("--accent-rgb");
    if (motion) {
      root.dataset.motion = motion;
    } else {
      delete root.dataset.motion;
    }
  }
  return colours;
}

export default {
  id: "settings",
  title: "Настройки",
  icon: "settings",
  order: 90,
  mount(el, ctx) {
    const { ui, fmt, api } = ctx;
    const { h } = ui;

    el.append(ui.pageHeader({
      title: "Настройки",
      subtitle: "Папки игры, данных и модов, внешний вид и поведение лаунчера.",
    }));
    const host = h("div", { class: "settings" },
      ui.card({}, ui.skeleton({ lines: 4 })), ui.card({}, ui.skeleton({ height: "12rem" })));
    el.append(host);

    let prefs = null;           // GET /api/appearance/prefs
    let folders = null;         // GET /api/appearance/folders
    let shownPrefs = "";
    let shownFolders = "";
    const parts = {};           // what is updated in place: { folderBody, accent, backgrounds, ... }

    // ------------------------------------------------------------ loading

    async function load() {
      const [p, f] = await Promise.all([api.get("/api/appearance/prefs"), api.get("/api/appearance/folders")]);
      return { p, f };
    }

    function failed(err) {
      host.replaceChildren(ui.banner({
        kind: "bad",
        title: "Настройки не загрузились",
        text: err && err.message ? err.message : String(err),
        actions: ui.button({ label: "Повторить", icon: "refresh", size: "s", onClick: start }),
      }));
    }

    async function start() {
      try {
        const { p, f } = await load();
        if (ctx.signal.aborted) {
          return;
        }
        prefs = p;
        folders = f;
        shownPrefs = JSON.stringify(p);
        shownFolders = JSON.stringify(f);
        build();
      } catch (err) {
        if (!ctx.signal.aborted) {
          failed(err);
        }
      }
    }

    // Another window, or this one, changed something: fetch again and redraw only what differs.
    async function resync() {
      if (!parts.built) {
        return;
      }
      try {
        const { p, f } = await load();
        if (ctx.signal.aborted) {
          return;
        }
        if (JSON.stringify(f) !== shownFolders) {
          showFolders(f);
        }
        if (JSON.stringify(p) !== shownPrefs) {
          showPrefs(p);
        }
      } catch (err) {
        console.warn("settings:", err && err.message);
      }
    }

    // ------------------------------------------------------------ folders

    function folderNote(what, info) {
      if (what === "game_dir") {
        if (!info.set) {
          return { tone: "warn", text: "Папка игры не выбрана: запускать нечего." };
        }
        return info.ok ? { tone: "ok", text: `${info.exe} на месте.` } : { tone: "bad", text: info.problem };
      }
      if (info.problem) {
        return { tone: "bad", text: info.problem };
      }
      if (what === "data_dir") {
        return info.exists ? null
          : { tone: "info", text: "Папки пока нет: скрипт запуска создаст её при первом запуске." };
      }
      if (!info.exists) {
        return { tone: "warn", text: "Такой папки нет: модов не будет, пока её нет." };
      }
      return info.mods === null || info.mods === undefined ? null
        : { tone: "info", text: info.mods ? `${fmt.count(info.mods, "мод", "мода", "модов")} в папке.`
          : "В папке пока нет ни одного мода." };
    }

    function folderRow(what, info) {
      const text = FOLDER_TEXT[what];
      const path = what === "game_dir" ? info.value : info.in_use;
      const pathEl = path
        ? h("div", { class: "settings-path mono selectable", title: path }, path)
        : h("div", { class: "settings-path settings-path--empty" }, "Не выбрана");
      const facts = h("div", { class: "settings-path__facts" },
        what !== "game_dir" && info.default ? ui.badge("по умолчанию") : null,
        info.disk ? ui.chip({ label: `Свободно на ${info.disk.drive} ${fmt.mb(info.disk.free_mb)}`, icon: "hard-drive",
          title: `Всего на диске ${fmt.mb(info.disk.total_mb)}` }) : null);
      const pickTitle = folders.can_pick ? null : "В режиме просмотра окно выбора не открывается.";
      const pick = ui.button({
        label: info.set === false || !path ? "Выбрать…" : "Изменить…",
        icon: "folder-open",
        kind: what === "game_dir" && !info.ok ? "primary" : "secondary",
        disabled: !folders.can_pick,
        title: pickTitle || "Откроется окно выбора папки Windows. Если его не видно, оно на панели задач.",
        onClick: () => pickFolder(what),
      });
      pick.dataset.focusKey = `pick-${what}`;
      const actions = [pick];
      if (what !== "game_dir" && !info.default) {
        const reset = ui.button({
          label: "По умолчанию", icon: "undo", kind: "ghost",
          title: "Вернуть папку по умолчанию",
          onClick: () => resetFolder(what),
        });
        reset.dataset.focusKey = `reset-${what}`;
        actions.push(reset);
      }
      if (path) {
        const open = ui.iconButton({ icon: "folder", label: "Открыть в Проводнике", onClick: () => openFolder(what) });
        open.dataset.focusKey = `open-${what}`;
        actions.push(open);
      }
      return ui.field({
        label: text.title,
        hint: text.hint(info.exe),
        note: folderNote(what, info),
        stack: true,
        control: h("div", { class: "settings-folder" },
          h("div", { class: "settings-folder__path" }, pathEl, facts),
          h("div", { class: "settings-folder__actions" }, actions)),
      });
    }

    function showFolders(next) {
      folders = next;
      shownFolders = JSON.stringify(next);
      const focused = document.activeElement && parts.folderBody && parts.folderBody.contains(document.activeElement)
        ? document.activeElement.dataset.focusKey : null;
      const rows = ["game_dir", "data_dir", "mods_dir"].map((what) => folderRow(what, next[what]));
      const running = next.game_running
        ? ui.banner({ kind: "warn", text: "Игра запущена: папку данных можно сменить, когда она закроется." })
        : null;
      parts.folderBody.replaceChildren(...[running, ...rows].filter(Boolean));
      parts.settingsDir.replaceChildren(next.settings_dir || fmt.DASH);
      parts.settingsDir.title = next.settings_dir || "";
      if (focused) {
        const again = parts.folderBody.querySelector(`[data-focus-key="${focused}"]`);
        if (again) {
          again.focus();
        }
      }
    }

    async function pickFolder(what) {
      const answer = await api.post("/api/appearance/pick-folder", { what });
      if (ctx.signal.aborted) {
        return;
      }
      showFolders(answer);
      if (answer.chosen) {
        ctx.toast(`${FOLDER_TEXT[what].title}: сохранено. Старый лаунчер видит ту же папку.`, "ok");
      }
    }

    async function resetFolder(what) {
      const answer = await api.post("/api/appearance/reset-folder", { what });
      if (!ctx.signal.aborted) {
        showFolders(answer);
        ctx.toast(`${FOLDER_TEXT[what].title}: снова по умолчанию.`, "ok");
      }
    }

    async function openFolder(what) {
      const answer = await api.post("/api/appearance/open-folder", { what });
      if (answer && answer.preview) {
        ctx.toast(`Режим просмотра: открылась бы папка ${answer.would_open}`, "info");
      }
    }

    // ------------------------------------------------------------ the look

    async function setPrefs(changes) {
      const answer = await api.post("/api/appearance/set", changes);
      takePrefs(answer);
      return answer;
    }

    function takePrefs(answer) {
      prefs = answer;
      shownPrefs = JSON.stringify(answer);
      ctx.applyAppearance(answer.look);
      showPicture();
    }

    function accentPicker() {
      const ids = prefs.accents.map((a) => a.id);
      const colours = accentColours(ids);
      let saved = prefs.prefs.accent;
      const group = h("div", { class: "swatches", role: "radiogroup", "aria-label": "Акцентный цвет" });
      const items = prefs.accents.map((accent) => {
        const [a, b, c] = colours[accent.id] || [];
        const item = h("button", {
          type: "button", role: "radio", class: "swatch", title: accent.name, "aria-label": accent.name,
          dataset: { accent: accent.id },
          style: { "--sw-a": a ? `rgb(${a})` : null, "--sw-b": b ? `rgb(${b})` : null, "--sw-c": c ? `rgb(${c})` : null },
        }, h("span", { class: "swatch__dot", "aria-hidden": "true" }, ui.icon("check", { class: "swatch__check" })),
        h("span", { class: "swatch__name" }, accent.name));
        item.addEventListener("pointerenter", () => ctx.applyAppearance({ accent: accent.id }));
        item.addEventListener("pointerleave", () => ctx.applyAppearance({ accent: saved }));
        item.addEventListener("click", () => choose(accent.id));
        group.append(item);
        return item;
      });

      function paint() {
        items.forEach((item) => {
          const on = item.dataset.accent === saved;
          item.setAttribute("aria-checked", on ? "true" : "false");
          item.tabIndex = on ? 0 : -1;
        });
        const name = prefs.accents.find((a) => a.id === saved);
        current.textContent = name ? name.name : "";
      }

      async function choose(id) {
        if (id === saved) {
          return;
        }
        const before = saved;
        saved = id;
        paint();
        ctx.applyAppearance({ accent: id });
        try {
          await setPrefs({ accent: id });
        } catch (err) {
          saved = before;
          paint();
          ctx.applyAppearance({ accent: before });
          ui.report(err);
        }
      }

      group.addEventListener("keydown", (event) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (!step && event.key !== "Home" && event.key !== "End") {
          return;
        }
        event.preventDefault();
        const at = Math.max(0, ids.indexOf(saved));
        const next = event.key === "Home" ? 0 : event.key === "End" ? ids.length - 1
          : (at + step + ids.length) % ids.length;
        items[next].focus();
        choose(ids[next]);
      });

      const current = h("span", { class: "swatches__current" });
      paint();
      group.setValue = (id) => {
        saved = id;
        paint();
      };
      parts.accent = group;
      return ui.card({
        title: "Акцентный цвет",
        subtitle: "Наведите на цвет, чтобы примерить его; щелчок сохраняет.",
        icon: "palette",
        actions: current,
      }, group);
    }

    function backgroundThumb(id) {
      if (id === "banner") {
        return h("img", { class: "bg-thumb__img", src: "/img/banner.svg", alt: "", draggable: "false" });
      }
      if (id === "picture") {
        const pic = prefs.picture;
        if (pic.chosen && pic.ok) {
          return h("img", {
            class: "bg-thumb__img", alt: "", draggable: "false",
            src: api.media("/media/appearance/background", { v: `${pic.size}-${pic.name}` }),
          });
        }
        return h("span", { class: "bg-thumb__empty" }, ui.icon("image"));
      }
      return h("span", { class: `bg-thumb__art bg-thumb__art--${id}`, "aria-hidden": "true" },
        id === "dusk" ? h("span", { class: "bg-thumb__sun" }) : null);
    }

    function backgroundPicker() {
      const group = h("div", { class: "bg-choices", role: "radiogroup", "aria-label": "Фон лаунчера" });
      let saved = prefs.prefs.background;
      let items = [];

      function render() {
        items = prefs.backgrounds.map((bg) => {
          const disabled = bg.id === "picture" && !(prefs.picture.chosen && prefs.picture.ok) && !prefs.can_pick;
          const item = h("button", {
            type: "button", role: "radio", class: "bg-choice", dataset: { bg: bg.id },
            "aria-disabled": disabled ? "true" : null,
            title: disabled ? "В режиме просмотра окно выбора не открывается." : null,
          }, h("span", { class: "bg-thumb" }, backgroundThumb(bg.id)),
          h("span", { class: "bg-choice__name" }, bg.name));
          item.addEventListener("click", () => {
            if (!disabled) {
              choose(bg.id);
            }
          });
          return item;
        });
        group.replaceChildren(...items);
        paint();
      }

      function paint() {
        items.forEach((item) => {
          const on = item.dataset.bg === saved;
          item.setAttribute("aria-checked", on ? "true" : "false");
          item.tabIndex = on ? 0 : -1;
        });
      }

      async function choose(id) {
        if (id === "picture" && !(prefs.picture.chosen && prefs.picture.ok)) {
          await pickPicture();
          return;
        }
        if (id === saved) {
          return;
        }
        const before = saved;
        saved = id;
        paint();
        try {
          await setPrefs({ background: id });
        } catch (err) {
          saved = before;
          paint();
          ui.report(err);
        }
      }

      group.addEventListener("keydown", (event) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (!step) {
          return;
        }
        event.preventDefault();
        const ids = items.filter((item) => item.getAttribute("aria-disabled") !== "true").map((i) => i.dataset.bg);
        const at = Math.max(0, ids.indexOf(saved));
        const next = ids[(at + step + ids.length) % ids.length];
        const target = items.find((item) => item.dataset.bg === next);
        if (target) {
          target.focus();
        }
        if (next !== "picture" || (prefs.picture.chosen && prefs.picture.ok)) {
          choose(next);
        }
      });

      render();
      group.setValue = (id) => {
        saved = id;
        render();
      };
      parts.backgrounds = group;

      parts.pictureInfo = h("div", { class: "bg-picture" });
      return ui.card({
        title: "Фон",
        subtitle: "За всеми страницами лаунчера. Картинка затеняется, чтобы текст оставался читаемым.",
        icon: "image",
      }, group, parts.pictureInfo);
    }

    function showPicture() {
      if (!parts.pictureInfo) {
        return;
      }
      const pic = prefs.picture;
      const pickLabel = pic.chosen ? "Другая картинка…" : "Выбрать картинку…";
      const pick = ui.button({
        label: pickLabel, icon: "folder-open", size: "s",
        disabled: !prefs.can_pick,
        title: prefs.can_pick ? "PNG, JPEG или WebP до 40 МБ" : "В режиме просмотра окно выбора не открывается.",
        onClick: pickPicture,
      });
      const forget = pic.chosen ? ui.button({
        label: "Убрать картинку", icon: "x", kind: "ghost", size: "s",
        onClick: async () => {
          takePrefs(await api.post("/api/appearance/forget-picture", {}));
          parts.backgrounds.setValue(prefs.prefs.background);
        },
      }) : null;
      let line;
      if (!pic.chosen) {
        line = h("p", { class: "bg-picture__text" },
          "Своя картинка: PNG, JPEG или WebP до 40 МБ. Лаунчер запоминает только путь к файлу и никуда его не копирует.");
      } else if (pic.ok) {
        line = h("p", { class: "bg-picture__text" },
          h("span", { class: "mono selectable" }, pic.name), ` · ${fmt.bytes(pic.size)}`);
      } else {
        line = h("p", { class: "bg-picture__text text-bad" }, `${pic.name}: ${pic.problem} Сейчас показан фон «Сумеречное свечение».`);
      }
      parts.pictureInfo.replaceChildren(line, h("div", { class: "bg-picture__actions" }, pick, forget));
    }

    async function pickPicture() {
      const answer = await api.post("/api/appearance/pick-picture", {});
      if (ctx.signal.aborted) {
        return;
      }
      takePrefs(answer);
      parts.backgrounds.setValue(answer.prefs.background);
      if (answer.chosen) {
        ctx.toast("Картинка выбрана и показана как фон.", "ok");
      }
    }

    function interfaceCard() {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
      const motion = ui.toggle({
        checked: prefs.prefs.motion === "on",
        ariaLabel: "Анимации интерфейса",
        onChange: (on) => setPrefs({ motion: on ? "on" : "off" }),
      });
      const motionField = ui.field({
        label: "Анимации",
        hint: "Плавные переходы и мягкое свечение главной кнопки. Выключите, если они отвлекают.",
        control: motion,
      });
      const noteReduced = () => motionField.setNote(reduced.matches
        ? { tone: "info", text: "В Windows выключены эффекты анимации, поэтому лаунчер их не показывает при любом значении." }
        : null);
      noteReduced();
      reduced.addEventListener("change", noteReduced);
      ctx.signal.addEventListener("abort", () => reduced.removeEventListener("change", noteReduced));

      const scale = ui.segmented({
        ariaLabel: "Масштаб интерфейса",
        size: "s",
        value: prefs.prefs.ui_scale,
        options: prefs.ui_scales.map((value) => ({ value, label: SCALE_LABEL(value) })),
        onChange: (value) => setPrefs({ ui_scale: value }),
      });
      const compact = ui.toggle({
        checked: Boolean(prefs.prefs.compact),
        ariaLabel: "Компактная панель разделов",
        onChange: (on) => setPrefs({ compact: on }),
      });
      parts.motion = motion;
      parts.scale = scale;
      parts.compact = compact;
      return ui.card({ title: "Интерфейс", icon: "monitor" },
        motionField,
        ui.field({
          label: "Масштаб интерфейса",
          hint: "Поверх масштаба Windows: текст, кнопки и отступы крупнее или мельче.",
          control: scale,
        }),
        ui.field({
          label: "Компактная панель разделов",
          hint: "Панель слева только со значками; названия разделов — во всплывающих подсказках. Если окно меньше "
            + "1100 пикселей в ширину, панель сворачивается так и без этой настройки.",
          control: compact,
        }));
    }

    function showPrefs(next) {
      prefs = next;
      shownPrefs = JSON.stringify(next);
      if (parts.accent) {
        parts.accent.setValue(next.prefs.accent);
      }
      if (parts.backgrounds) {
        parts.backgrounds.setValue(next.prefs.background);
      }
      if (parts.motion) {
        parts.motion.setValue(next.prefs.motion === "on");
      }
      if (parts.scale) {
        parts.scale.setValue(next.prefs.ui_scale);
      }
      if (parts.notify) {
        parts.notify.setValue(next.prefs.notify_shaders);
      }
      if (parts.compact) {
        parts.compact.setValue(Boolean(next.prefs.compact));
      }
      showPicture();
    }

    // ------------------------------------------------------------ behaviour and language

    function behaviourCard() {
      const notify = ui.toggle({
        checked: prefs.prefs.notify_shaders,
        ariaLabel: "Сообщать о конце подготовки шейдеров",
        onChange: (on) => setPrefs({ notify_shaders: on }),
      });
      parts.notify = notify;
      const windowsField = ui.field({
        label: "Уведомление Windows",
        hint: "То же сообщение в центре уведомлений Windows, когда окно лаунчера свёрнуто или в фоне. Разрешение "
          + "даёт браузер окна лаунчера; у каждого запуска лаунчера свой адрес, поэтому оно может понадобиться снова.",
        control: h("span"),
      });
      // What the browser of this window says (Notification.permission): nothing here is assumed.
      const showPermission = () => {
        const slot = windowsField.querySelector(".field__control") || windowsField.lastElementChild;
        let control;
        if (typeof Notification !== "function") {
          control = ui.unavailable("браузер этого окна не умеет показывать уведомления Windows.");
        } else if (Notification.permission === "granted") {
          control = ui.badge("разрешены", "ok");
        } else if (Notification.permission === "denied") {
          control = ui.unavailable("уведомления запрещены в настройках сайта у браузера окна лаунчера.");
        } else {
          control = ui.button({
            label: "Разрешить", icon: "bell", size: "s",
            onClick: async () => {
              const answer = await Notification.requestPermission();
              showPermission();
              if (answer === "granted") {
                ctx.toast("Уведомления Windows разрешены.", "ok");
              }
            },
          });
        }
        if (slot) {
          slot.replaceChildren(control);
        }
      };
      showPermission();
      return ui.card({ title: "Поведение", icon: "bell" },
        ui.field({
          label: "Сообщать о конце подготовки шейдеров",
          hint: "Когда подготовка шейдеров перед запуском шла дольше 30 секунд, на любой странице лаунчера "
            + "появится сообщение о том, что она закончилась.",
          control: notify,
        }),
        windowsField);
    }

    function languageCard() {
      return ui.card({ title: "Язык", icon: "book" },
        ui.field({
          label: "Интерфейс: русский",
          hint: "Другого языка у лаунчера нет. Тексты самой игры задаются в её настройках.",
        }));
    }

    function storageCard() {
      parts.settingsDir = h("div", { class: "settings-path mono selectable" });
      const open = ui.button({
        label: "Открыть папку", icon: "folder", size: "s",
        onClick: () => openFolder("settings"),
      });
      return ui.card({ title: "Где хранятся настройки", icon: "save", actions: open },
        ui.kv([
          ["Лаунчер VICTORA", parts.settingsDir, "appearance.json и файлы других разделов"],
          ["Папки игры, данных и модов", h("span", { class: "mono selectable" }, "%APPDATA%\\Leonida\\launcher.json"),
            "общий файл со старым лаунчером Leonida"],
        ], { stack: true }));
    }

    // ------------------------------------------------------------ the page

    function build() {
      parts.folderBody = h("div", { class: "settings-folders" });
      const reset = ui.button({
        label: "Сбросить внешний вид", icon: "undo", kind: "ghost", size: "s",
        onClick: async () => {
          const sure = await ctx.confirm({
            title: "Сбросить внешний вид?",
            text: "Цвет, фон, анимации, масштаб и сообщения вернутся к исходным. Выбранная картинка будет забыта "
              + "(сам файл останется на месте). Папки не изменятся.",
            confirmLabel: "Сбросить",
          });
          if (sure) {
            const answer = await api.post("/api/appearance/reset", { confirm: true });
            showPrefs(answer);
            ctx.applyAppearance(answer.look);
            ctx.toast("Внешний вид сброшен.", "ok");
          }
        },
      });

      host.replaceChildren(
        ui.section({
          title: "Папки",
          description: "Хранятся вместе со старым лаунчером Leonida: он видит те же папки. Путь выбирается "
            + "только в окне Windows.",
        }, ui.card({ icon: "folder", title: "Игра, данные и моды" }, parts.folderBody)),
        ui.section({ title: "Внешний вид", actions: reset },
          accentPicker(),
          ui.grid({ min: "34rem" }, backgroundPicker(), interfaceCard())),
        ui.section({ title: "Поведение и язык" },
          ui.grid({ min: "34rem" }, behaviourCard(), languageCard())),
        ui.section({ title: "Файлы" }, storageCard()),
      );
      parts.built = true;
      showFolders(folders);
      showPicture();
    }

    ctx.on("changed", (data) => {
      if (!data || !data.module || data.module === "appearance") {
        resync();
      }
    });
    ctx.on("lost", resync);

    start();
    return () => {
      // A preview left on by a pointer that never left a swatch: put the saved look back.
      const state = ctx.state();
      if (state && state.appearance) {
        ctx.applyAppearance(state.appearance);
      } else if (prefs) {
        ctx.applyAppearance(prefs.look);
      }
    };
  },
};
