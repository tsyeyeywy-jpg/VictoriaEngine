// VICTORA Engine Launcher — page "Управление" (owner: CONTROLS).
// The mouse, keyboard and gamepad settings of the D3D12 runtime and its key remapping (LEONIDA_KBM_REMAP). What the
// page shows comes from /api/controls/schema (the runtime's own key tables, copied from kbm.rs and checked against
// it by tests/test_victora_controls.py) and /api/controls/state; every change is a POST that answers the new state.
// The backend works out what a rebinding changes (the key left behind, the action that swaps onto it), and the page
// shows that before anything is saved. Nothing here reaches the game before its next start.

const TAB_IDS = ["mouse", "foot", "vehicle", "gamepad", "prompts"];
const CONTEXT_WORD = { foot: "Пешком", vehicle: "В транспорте" };
const CONTEXT_ICON = { foot: "walk", vehicle: "car" };
const MODIFIER_CODES = new Set(["ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "AltLeft", "AltRight"]);
const SENS_STEPS = 1000;

/**
 * The runtime's name (kbm.rs KEY_NAMES) of the key a keydown or keyup reports, or null when the runtime has no name
 * for it. Letters follow the active layout as Windows' virtual keys do (event.key when it is a Latin letter: the key
 * labelled Y on a German keyboard is Y), and fall back to the position on a Cyrillic layout (the key with Ц is W).
 * With Num Lock off Windows reports the number pad as the arrows and Home/End: so does this.
 */
export function keyNameOf(event, schema) {
  const code = typeof event.code === "string" ? event.code : "";
  const key = typeof event.key === "string" ? event.key : "";
  if (/^Key[A-Z]$/.test(code) && /^[a-z]$/i.test(key)) {
    return key.toUpperCase();
  }
  if (/^Numpad\d$/.test(code) && !/^\d$/.test(key)) {
    return Object.prototype.hasOwnProperty.call(schema.numlock_off, code) ? schema.numlock_off[code] : null;
  }
  if (!code && MODIFIER_KEYS[key]) {
    // An event without a position (some synthetic ones): the side is in event.location (2: the right one).
    return `${event.location === 2 ? "R" : "L"}${MODIFIER_KEYS[key]}`;
  }
  return Object.prototype.hasOwnProperty.call(schema.browser_codes, code) ? schema.browser_codes[code] : null;
}

const MODIFIER_KEYS = { Shift: "Shift", Control: "Ctrl", Alt: "Alt" };

/** Whether a key event is Shift, Ctrl or Alt: those are taken when let go, so that Shift+Tab can leave the field. */
function isModifier(event) {
  return MODIFIER_CODES.has(event.code) || (!event.code && Boolean(MODIFIER_KEYS[event.key]));
}

/** The runtime's name of a mouse button (MouseEvent.button 0..4), or null. */
export function mouseNameOf(event, schema) {
  const name = schema.mouse_buttons[String(event.button)];
  return name || null;
}

/** The right stick a steady mouse speed (cursor pixels a second) gives: gameinput.rs MouseLook::step. */
export function stickOf(speed, { sensitivity, deadzone, curve }, look) {
  const push = speed / (look.full_speed / sensitivity);
  if (!(push >= look.least_push)) {
    return 0;
  }
  return deadzone + (1 - deadzone) * Math.min(push, 1) ** curve;
}

/** Sensitivity on a logarithmic slider (position 0..1000 for 0.1..10), so that 0.5 to 2 has room. */
export function sensFromPos(position) {
  return Math.round(0.1 * 100 ** (position / SENS_STEPS) * 100) / 100;
}

export function posFromSens(value) {
  const v = Math.min(10, Math.max(0.1, Number(value) || 1));
  return Math.round((SENS_STEPS * Math.log(v / 0.1)) / Math.log(100));
}

export default {
  id: "controls",
  title: "Управление",
  icon: "gamepad",
  order: 30,
  mount(el, ctx) {
    const { ui, fmt, api } = ctx;
    const { h } = ui;
    const cleanups = [];
    let openDialog = null;
    // replaceChildren() writes null as the text "null": this skips null and false as ui.append does.
    const put = (target, ...children) => ui.append(ui.clear(target), ...children);

    const headActions = h("div", { class: "ctl-head-actions" });
    el.append(ui.pageHeader({
      title: "Управление",
      subtitle: "Мышь, клавиатура и геймпад в рантайме D3D12. Всё сохраняется сразу и действует со следующего "
        + "запуска игры.",
      actions: headActions,
    }));
    const body = h("div", { class: "ctl-body" });
    el.append(body);

    async function start() {
      headActions.replaceChildren();
      body.replaceChildren(ui.skeleton({ height: "7rem" }), ui.skeleton({ lines: 8 }));
      let schema;
      let state;
      try {
        [schema, state] = await Promise.all([api.get("/api/controls/schema"), api.get("/api/controls/state")]);
      } catch (err) {
        if (ctx.signal.aborted) {
          return;
        }
        body.replaceChildren(ui.banner({
          kind: "bad", title: "Настройки управления не загрузились", text: err.message,
          actions: ui.button({ label: "Повторить", icon: "refresh", onClick: start }),
        }));
        return;
      }
      if (!ctx.signal.aborted) {
        build(schema, state);
      }
    }

    function build(schema, initial) {
      let state = initial;
      let lastWrite = 0;
      const watchers = new Set();
      const keyInfo = new Map(schema.keys.map((k) => [k.name, k]));
      const groupOf = new Map();
      for (const group of schema.groups) {
        for (const name of group.keys) {
          groupOf.set(name, group.label);
        }
      }
      const categoryLabel = new Map(schema.categories.map((c) => [c.id, c.label]));
      const capText = (name) => (keyInfo.get(name) || {}).cap || name;
      const keyLabel = (name) => (keyInfo.get(name) || {}).label || name;
      const rowsOf = () => schema.layouts[state.layout] || [];
      const rowMap = () => new Map(rowsOf().map((r) => [r.key, r]));

      /** Runs fn(state) now and after each change of the state, until the page is left. */
      function watch(fn) {
        watchers.add(fn);
        fn(state);
      }

      function apply(next) {
        if (ctx.signal.aborted || !next) {
          return;
        }
        state = next;
        for (const fn of watchers) {
          try {
            fn(state);
          } catch (err) {
            ui.report(err);
          }
        }
      }

      async function post(path, payload) {
        lastWrite = Date.now();
        try {
          const next = await api.post(path, payload);
          if (!payload.dry_run) {
            apply(next);
          }
          return next;
        } finally {
          lastWrite = Date.now();
        }
      }

      const setOption = (name, value) => post("/api/controls/option", { name, value });

      // Another window of the launcher changed them.
      ctx.on("changed", async (data) => {
        if (!data || data.module !== "controls" || Date.now() - lastWrite < 2000) {
          return;
        }
        try {
          apply(await api.get("/api/controls/state"));
        } catch (err) {
          // The page keeps what it has; the shell shows a lost connection by itself.
        }
      });

      // ---------------------------------------------------------------- small pieces

      /** A key cap: the runtime's key with its Cyrillic letter under it where the Russian layout has one. */
      function cap(name, { big } = {}) {
        const info = keyInfo.get(name) || { cap: name, label: name };
        return h("span", { class: ["ctl-cap", big && "ctl-cap--big"], title: info.label },
          ui.kbd(info.cap),
          info.ru ? h("span", { class: "ctl-cap__ru", "aria-hidden": "true" }, info.ru) : null);
      }

      /** "Пешком: ...; в транспорте: ..." of a layout key in the layout in use. */
      function meaningsOf(name) {
        if (!name || name === "None") {
          return "ничего";
        }
        const row = rowMap().get(name);
        const foot = row && row.foot ? row.foot.does : null;
        const vehicle = row && row.vehicle ? row.vehicle.does : null;
        if (!foot && !vehicle) {
          return "ничего";
        }
        if (foot === vehicle) {
          return foot;
        }
        return `пешком: ${foot || "ничего"}; в транспорте: ${vehicle || "ничего"}`;
      }

      function isDefaultBinding(row) {
        const keys = state.bindings[row.key] || [];
        return keys.length === 1 && keys[0] === row.key;
      }

      function movedCount(s) {
        return Object.entries(s.bindings).filter(([action, keys]) => !(keys.length === 1 && keys[0] === action))
          .length;
      }

      /** A control with the small "back to the default" button beside it. */
      function withReset(control, name, defaultText) {
        const reset = ui.iconButton({
          icon: "undo", size: "s", label: `Вернуть по умолчанию (${defaultText})`,
          onClick: () => post("/api/controls/reset", { what: "option", name }),
        });
        reset.classList.add("ctl-reset");
        watch((s) => reset.classList.toggle("is-hidden", s.options[name] === s.defaults[name]));
        const wrap = h("div", { class: "ctl-control" }, control, reset);
        wrap.control = control.control || control;
        return wrap;
      }

      function optionToggle(name) {
        const toggle = ui.toggle({
          checked: state.options[name], ariaLabel: schema.options[name].label,
          onChange: (on) => setOption(name, on),
        });
        watch((s) => toggle.setValue(s.options[name]));
        return toggle;
      }

      function optionSegmented(name, options, ariaLabel) {
        const seg = ui.segmented({
          options, value: state.options[name], ariaLabel, onChange: (value) => setOption(name, value),
        });
        watch((s) => seg.setValue(s.options[name]));
        return seg;
      }

      /** A slider whose value is not overwritten while the user holds it. */
      function optionSlider(name, { min, max, step, format, toValue = (v) => v, fromValue = (v) => v, onInput }) {
        const slider = ui.slider({
          min, max, step, value: fromValue(state.options[name]), format, ariaLabel: schema.options[name].label,
          onInput, onChange: (v) => setOption(name, toValue(v)),
        });
        watch((s) => {
          if (document.activeElement !== slider.control || Date.now() - lastWrite > 1500) {
            slider.setValue(fromValue(s.options[name]));
          }
        });
        return slider;
      }

      // ---------------------------------------------------------------- the head of the page

      const changedBadge = h("span", { class: "ctl-changed" });
      watch((s) => {
        const n = s.changed.length + movedCount(s);
        changedBadge.replaceChildren(n
          ? ui.badge(`Изменено: ${fmt.int(n)}`, "accent")
          : ui.badge("Всё по умолчанию"));
      });
      headActions.append(changedBadge, ui.button({
        label: "Сбросить всё", icon: "undo", kind: "ghost",
        onClick: async () => {
          const sure = await ctx.confirm({
            title: "Сбросить всё управление?",
            text: "Мышь, раскладка, переназначенные клавиши, подсказки кнопок и геймпад вернутся к значениям "
              + "рантайма по умолчанию. Игра получит их при следующем запуске.",
            danger: true, confirmLabel: "Сбросить",
          });
          if (sure) {
            await post("/api/controls/reset", { what: "all", confirm: true });
            ctx.toast("Управление сброшено к значениям по умолчанию", "ok");
          }
        },
      }));

      // ---------------------------------------------------------------- what the game gets

      const runSlot = h("div");
      let running = Boolean((ctx.state() || {}).runner && ctx.state().runner.running);
      function paintRun() {
        put(runSlot, running ? ui.banner({
          kind: "warn", title: "Игра запущена",
          text: "Она читает эти настройки только при запуске: изменения подействуют после перезапуска игры.",
        }) : null);
      }
      paintRun();
      ctx.on("run", (data) => {
        running = Boolean(data && data.running);
        paintRun();
      });
      ctx.on("state", (s) => {
        if (s && s.runner && typeof s.runner.running === "boolean") {
          running = s.runner.running;
          paintRun();
        }
      });

      const wiredSlot = h("div", { class: "ctl-wired" });
      const wordsSlot = h("div");
      const summary = ui.card({
        title: "Что получит игра при запуске", icon: "terminal",
        subtitle: "Переменные рантайма, которые отличаются от его значений по умолчанию",
      }, wiredSlot, wordsSlot);
      watch((s) => {
        wordsSlot.replaceChildren(s.more_text.length
          ? h("ul", { class: "ctl-words", "aria-label": "Переменные для запуска" },
            s.more_text.map((word) => h("li", { class: "mono selectable" }, word)))
          : h("p", { class: "muted" }, "Всё как в рантайме по умолчанию: игре ничего передавать не нужно."));
        const w = s.wired;
        let note = null;
        if (w && w.known && w.ok && s.more_text.length) {
          note = { tone: "ok", icon: "check-circle", text: "Команда запуска передаёт эти настройки игре (-MoreText)." };
        } else if (w && w.known && !w.ok) {
          note = { tone: "warn", icon: "alert",
            text: `${w.reason} Не хватает: ${fmt.list(w.missing)}.` };
        } else if (w && !w.known) {
          note = { tone: null, icon: "info", text: `Команду запуска сейчас не проверить: ${w.reason}` };
        }
        put(wiredSlot, note ? h("p", { class: "ctl-note", "data-tone": note.tone },
          ui.icon(note.icon), h("span", {}, note.text)) : null);
      });

      // ---------------------------------------------------------------- tabs

      const route = ctx.route();
      const tabsEl = ui.tabs({
        ariaLabel: "Разделы управления",
        value: TAB_IDS.includes(route[0]) ? route[0] : "mouse",
        onChange: (id) => {
          ctx.setRoute([id]);
          onTab(id);
        },
        items: [
          { id: "mouse", label: "Мышь", icon: "mouse", render: (panel) => mouseTab(panel) },
          { id: "foot", label: "Клавиатура: пешком", icon: "walk", render: (panel) => keyboardTab(panel, "foot") },
          { id: "vehicle", label: "Клавиатура: транспорт", icon: "car",
            render: (panel) => keyboardTab(panel, "vehicle") },
          { id: "gamepad", label: "Геймпад", icon: "gamepad", render: (panel) => gamepadTab(panel) },
          { id: "prompts", label: "Подсказки кнопок", icon: "eye", render: (panel) => promptsTab(panel) },
        ],
      });
      ctx.on("route", (data) => {
        const id = data && data.rest && data.rest[0];
        if (TAB_IDS.includes(id) && tabsEl.getValue() !== id) {
          tabsEl.select(id);
          onTab(id);
        }
      });
      const tabHooks = new Map();
      function onTab(id) {
        const hook = tabHooks.get(id);
        if (hook) {
          hook();
        }
      }

      body.replaceChildren(runSlot, summary, tabsEl);

      // ---------------------------------------------------------------- the mouse

      function mouseTab(panel) {
        const look = schema.mouse_look;
        const live = { ...pickMouse(state.options) };

        const lookToggle = optionToggle("mouse_look");
        const lookField = ui.field({
          label: "Обзор мышью",
          hint: "Щелчок левой кнопкой в окне игры забирает мышь (этот щелчок не стреляет), Esc отдаёт её обратно. "
            + "Выключено: мышь не поворачивает камеру (остаются I, J, K, L и геймпад), а её кнопки работают "
            + "всегда, пока окно игры в фокусе.",
          control: withReset(lookToggle, "mouse_look", "вкл."),
        });

        const sensSlider = optionSlider("mouse_sensitivity", {
          min: 0, max: SENS_STEPS, step: 1, format: (p) => fmt.num(sensFromPos(p), 2),
          toValue: sensFromPos, fromValue: posFromSens,
          onInput: (p) => {
            live.sensitivity = sensFromPos(p);
            paintCurve();
            paintSensHint(live.sensitivity);
          },
        });
        const sensField = ui.field({
          label: "Чувствительность", control: withReset(sensSlider, "mouse_sensitivity", "1"),
        });
        function paintSensHint(sens) {
          sensField.setHint(`Стик отклоняется до упора при ${fmt.int(look.full_speed / sens)} пикселях курсора `
            + "в секунду. По умолчанию 1.");
        }

        const invertField = ui.field({
          label: "Инверсия по вертикали", hint: "Мышь от себя — камера вниз.",
          control: withReset(optionToggle("mouse_invert_y"), "mouse_invert_y", "выкл."),
        });

        const curveSlider = optionSlider("mouse_curve", {
          min: 0.2, max: 2, step: 0.05, format: (v) => fmt.num(v, 2),
          onInput: (v) => {
            live.curve = v;
            paintCurve();
          },
        });
        const curveField = ui.field({
          label: "Кривая отклика",
          hint: "Меньше 1 — медленные движения поворачивают сильнее; больше 1 — точнее на малых скоростях. "
            + "По умолчанию 0,6.",
          control: withReset(curveSlider, "mouse_curve", "0,6"),
        });

        const deadSlider = optionSlider("mouse_deadzone", {
          min: 0, max: 0.9, step: 0.01, format: (v) => fmt.num(v, 2),
          onInput: (v) => {
            live.deadzone = v;
            paintCurve();
          },
        });
        const deadField = ui.field({
          label: "Начальное отклонение стика",
          hint: "Самое малое движение мыши сразу даёт стику это отклонение, чтобы пройти мёртвую зону самой игры. "
            + "По умолчанию 0,24.",
          badges: [ui.badge("не измерено", "warn")],
          control: withReset(deadSlider, "mouse_deadzone", "0,24"),
        });

        const settingsCard = ui.card({ title: "Обзор мышью", icon: "mouse",
          subtitle: "Движение мыши становится правым стиком: игра сама мышь не читает" },
        lookField, sensField, invertField, curveField, deadField);

        const chart = ui.chart({
          height: "14rem", unit: "", yMin: 0, yMax: 1, xMin: 0, label: "Отклик мыши",
          formatX: (v) => fmt.int(v), formatY: (v) => fmt.share(v), series: [],
        });
        cleanups.push(() => chart.destroy());
        const facts = h("div");
        function paintCurve() {
          const defaults = { sensitivity: state.defaults.mouse_sensitivity, curve: state.defaults.mouse_curve,
            deadzone: state.defaults.mouse_deadzone };
          const full = look.full_speed / live.sensitivity;
          const xMax = Math.max(full, look.full_speed) * 1.25;
          const points = (tune) => {
            const out = [];
            const threshold = look.least_push * (look.full_speed / tune.sensitivity);
            for (let i = 0; i <= 200; i += 1) {
              const x = (xMax * i) / 200;
              out.push([x, stickOf(x, tune, look)]);
              if (x < threshold && (xMax * (i + 1)) / 200 >= threshold) {
                out.push([threshold, stickOf(threshold, tune, look)]);
              }
            }
            return out;
          };
          chart.update({
            xMax,
            series: [
              { name: "Сейчас", color: "accent", points: points(live) },
              { name: "По умолчанию", color: "text-3", fill: false, width: 1.5, points: points(defaults) },
            ],
          });
          facts.replaceChildren(ui.kv([
            ["Стик до упора", `от ${fmt.int(full)} пкс/с`],
            ["Стик в покое", `медленнее ${fmt.num(look.least_push * full, 1)} пкс/с`],
            ["Самое малое движение", fmt.share(live.deadzone)],
          ]));
        }
        // (After the chart exists: the watcher runs at once.)
        watch((s) => {
          Object.assign(live, pickMouse(s.options));
          paintSensHint(live.sensitivity);
          const off = !s.options.mouse_look;
          for (const [field, slider] of [[sensField, sensSlider], [curveField, curveSlider], [deadField, deadSlider]]) {
            slider.setDisabled(off);
            field.setDisabled(off);
          }
          sensField.setNote(off ? { text: "Действует только при обзоре мышью.", tone: null, icon: "info" } : null);
          paintCurve();
        });
        const curveCard = ui.card({ title: "Отклик", icon: "activity",
          subtitle: "Скорость курсора за последние 40 мс → отклонение правого стика, по формуле рантайма" },
        chart, facts,
        h("p", { class: "ctl-small" }, "Рантайм считает движение курсора, поэтому скорость указателя Windows и "
          + "«Повышенная точность установки указателя» тоже влияют. Ползунки меняют кривую сразу; в игру "
          + "она попадёт при следующем запуске."));

        panel.append(ui.grid({ min: "26rem" }, settingsCard, curveCard));
      }

      function pickMouse(options) {
        return { sensitivity: options.mouse_sensitivity, curve: options.mouse_curve, deadzone: options.mouse_deadzone };
      }

      // ---------------------------------------------------------------- the keyboard (one tab for each context)

      function keyboardTab(panel, context) {
        const other = context === "foot" ? "vehicle" : "foot";
        panel.append(ui.banner({
          kind: "info", title: "Одна клавиша — два действия",
          text: "У клавиши одно значение пешком и другое в транспорте (W — идти и газ). Переназначая клавишу, вы "
            + "переносите оба: второе видно в соседней вкладке. Действует со следующего запуска; переназначение "
            + `понимают сборки рантайма с ${fmt.day(`${schema.remap_since}T12:00:00`)} года. Подсказки на экране `
            + "показывают клавиши по умолчанию: игра о переназначении не знает. Геймпад это не меняет, а Alt+Tab, "
            + "Alt+Enter, Alt+Пробел и Alt+Esc остаются сочетаниями Windows.",
        }));

        panel.append(context === "foot" ? layoutCard() : switchCard());

        let query = "";
        const search = ui.input({
          placeholder: "Найти действие или клавишу", icon: "search", ariaLabel: "Поиск по действиям и клавишам",
          onInput: (text) => {
            query = text.trim().toLowerCase();
            paint();
          },
        });
        search.classList.add("ctl-search");
        const resetAll = ui.button({
          label: "Вернуть все клавиши", icon: "undo", kind: "ghost", size: "s",
          onClick: async () => {
            const sure = await ctx.confirm({
              title: "Вернуть все клавиши на места?",
              text: "Список переназначений очистится: каждая клавиша снова будет делать то, что в раскладке по "
                + "умолчанию. Мышь и другие настройки не изменятся.",
              danger: true, confirmLabel: "Вернуть",
            });
            if (sure) {
              await post("/api/controls/reset", { what: "keys", confirm: true });
              ctx.toast("Все клавиши на своих местах", "ok");
            }
          },
        });
        const groupsHost = h("div", { class: "ctl-groups" });
        panel.append(ui.card({
          title: context === "foot" ? "Клавиши пешком" : "Клавиши в транспорте", icon: CONTEXT_ICON[context],
          subtitle: "Слева — что делает клавиша здесь, под ним — во второй таблице",
          actions: [search, resetAll],
        }, groupsHost));
        panel.append(remapCard());

        function matches(row) {
          if (!query) {
            return true;
          }
          const keys = state.bindings[row.key] || [];
          const words = [row[context].does, row[other] ? row[other].does : "", row[context].button, row.key,
            keyLabel(row.key), ...keys.map(keyLabel), ...keys.map(capText),
            ...keys.map((k) => (keyInfo.get(k) || {}).ru || "")];
          return words.some((word) => String(word).toLowerCase().includes(query));
        }

        const columns = [
          { key: "does", label: "Действие", render: (row) => actionCell(row, context, other) },
          { key: "keys", label: "Клавиша", width: "8.5rem", render: (row) => keysCell(row) },
          { key: "pad", label: "Геймпад", width: "8rem", render: (row) => padCell(row, context) },
          { key: "act", label: "", align: "right", nowrap: true, width: "1%", render: (row) => rowActions(row, context) },
        ];

        function paint() {
          const focused = document.activeElement && document.activeElement.dataset
            ? document.activeElement.dataset.ctlFocus : null;
          const rows = rowsOf().filter((row) => row[context] && matches(row));
          const groups = new Map();
          for (const row of rows) {
            const cat = row[context].category;
            if (!groups.has(cat)) {
              groups.set(cat, []);
            }
            groups.get(cat).push(row);
          }
          const parts = [];
          for (const { id } of schema.categories) {
            const list = groups.get(id);
            if (!list) {
              continue;
            }
            parts.push(h("div", { class: "ctl-group" },
              h("h4", { class: "ctl-group__title" }, categoryLabel.get(id)),
              ui.table({ columns, rows: list, dense: true, caption: categoryLabel.get(id) })));
          }
          groupsHost.replaceChildren(...(parts.length ? parts : [ui.emptyState({
            compact: true, icon: "search", title: "Ничего не нашлось",
            text: "Попробуйте другое слово или название клавиши.",
          })]));
          if (focused) {
            const again = groupsHost.querySelector(`[data-ctl-focus="${CSS.escape(focused)}"]`);
            if (again) {
              again.focus();
            }
          }
        }
        watch(paint);
      }

      function actionCell(row, context, other) {
        return h("div", { class: "ctl-act" },
          h("div", { class: "ctl-act__name" }, row[context].does),
          h("div", { class: "ctl-act__other" }, ui.icon(CONTEXT_ICON[other]),
            h("span", {}, `${CONTEXT_WORD[other]}: ${row[other] ? row[other].does : "ничего"}`)),
          row.note ? h("div", { class: "ctl-act__note" }, row.note) : null);
      }

      function keysCell(row) {
        const keys = state.bindings[row.key] || [];
        const moved = !isDefaultBinding(row);
        return h("div", { class: ["ctl-keys", moved && "is-changed"] },
          h("div", { class: "ctl-keys__caps" }, keys.length ? keys.map((k) => cap(k)) : ui.badge("нет клавиши", "warn")),
          moved ? h("div", { class: "ctl-keys__default" }, `по умолчанию: ${capText(row.key)}`) : null);
      }

      function padCell(row, context) {
        const same = row[context].same_as || [];
        return h("div", { class: "ctl-padcell" },
          h("span", { class: "ctl-padcell__button" }, row[context].button),
          same.length ? h("span", { class: "ctl-padcell__same" }, `та же, что у ${same.map(capText).join(", ")}`)
            : null);
      }

      function rowActions(row, context) {
        const does = row[context].does;
        const rebind = ui.button({
          label: "Переназначить", icon: "edit", size: "s",
          onClick: () => rebindFlow(row, context, { also: false }),
        });
        rebind.dataset.ctlFocus = `rebind-${row.key}`;
        rebind.setAttribute("aria-label", `Переназначить: ${does}`);
        const add = ui.iconButton({
          icon: "plus", size: "s", label: `Ещё одна клавиша для действия «${does}»`,
          onClick: () => rebindFlow(row, context, { also: true }),
        });
        add.dataset.ctlFocus = `add-${row.key}`;
        const back = ui.iconButton({
          icon: "undo", size: "s", label: `Вернуть клавишу по умолчанию (${capText(row.key)})`,
          disabled: isDefaultBinding(row),
          onClick: async () => {
            const next = await post("/api/controls/reset", { what: "action", action: row.key });
            const changes = (next.result && next.result.changes) || [];
            ctx.toast(changes.length > 2
              ? `Клавиша ${capText(row.key)} на месте; заодно вернулись ${fmt.count(changes.length - 1, "клавиша", "клавиши", "клавиш")}`
              : `Клавиша ${capText(row.key)} снова на месте`, "ok");
          },
        });
        back.dataset.ctlFocus = `back-${row.key}`;
        return h("div", { class: "table__actions" }, rebind, add, back);
      }

      function layoutCard() {
        const seg = optionSegmented("kbm_layout", [
          { value: "gta", label: "Как в GTA V", title: "Две таблицы: пешком и в транспорте" },
          { value: "classic", label: "Классическая", title: "Одна таблица на всё, как в прежних сборках" },
        ], "Раскладка клавиатуры");
        const field = ui.field({
          label: "Раскладка",
          hint: "«Как в GTA V»: две таблицы, пешком и в транспорте, рантайм сам понимает, где игрок. "
            + "«Классическая» — прежняя раскладка рантайма: одна таблица на всё, W A S D и I J K L — стики, Z и V — "
            + "курки, Q и E — бамперы.",
          control: withReset(seg, "kbm_layout", "как в GTA V"),
        });
        watch((s) => field.setNote(s.layout === "classic" && s.remap.pairs.length ? {
          tone: "warn", text: "Список переназначений остаётся прежним, но в классической таблице те же клавиши значат "
            + "другое. Проверьте таблицу ниже.",
        } : null));
        return ui.card({ title: "Раскладка", icon: "keyboard" }, field);
      }

      function switchCard() {
        const seg = optionSegmented("kbm_drive", [
          { value: "auto", label: "Авто" }, { value: "on", label: "Всегда" }, { value: "off", label: "Никогда" },
        ], "Таблица транспорта");
        const driveField = ui.field({
          label: "Когда клавиши — транспортные",
          hint: "«Авто»: рантайм читает из игры, сидит ли игрок в транспорте; если прочитать не удаётся, "
            + "транспортные клавиши включает Caps Lock. «Всегда» и «Никогда» — для проверки: игра не читается, "
            + "Caps Lock не работает.",
          control: withReset(seg, "kbm_drive", "авто"),
        });
        const settle = optionSlider("kbm_settle_ms", {
          min: 0, max: 3000, step: 50, format: (v) => `${fmt.int(v)} мс`,
        });
        const settleField = ui.field({
          label: "Пауза при смене таблицы",
          hint: "Сколько после посадки или выхода молчат клавиши, которые меняют смысл (W, S, кнопки мыши, Shift, "
            + "Ctrl, Q, E, X, H): удержанный выстрел не станет газом. Удержанная клавиша в любом случае ждёт, пока "
            + "её отпустят и нажмут снова. По умолчанию 400 мс.",
          control: withReset(settle, "kbm_settle_ms", "400 мс"),
        });
        watch((s) => {
          const classic = s.layout === "classic";
          seg.setDisabled(classic);
          settle.setDisabled(classic);
          driveField.setDisabled(classic);
          settleField.setDisabled(classic);
          driveField.setNote(classic ? { text: "В классической раскладке таблица одна: не действует.", icon: "info" }
            : null);
        });
        return ui.card({ title: "Переход между таблицами", icon: "swap" }, driveField, settleField);
      }

      function remapCard() {
        const textEl = h("code", { class: "ctl-remap__text mono selectable" });
        const flags = h("div", { class: "ctl-flags" });
        const notes = h("div", { class: "ctl-notes" });
        const table = ui.table({
          dense: true, caption: "Пары переназначения",
          columns: [
            { key: "from", label: "Нажатая клавиша", render: (p) => cap(p.from) },
            { key: "to", label: "Считается как", render: (p) => (p.to === "None" ? ui.badge("ничего") : cap(p.to)) },
            { key: "means", label: "Что делает", render: (p) => h("span", { class: "muted" }, meaningsOf(p.to)) },
            { key: "x", label: "", align: "right", width: "1%", render: (p) => ui.iconButton({
              icon: "x", size: "s", label: `Убрать пару ${p.from}:${p.to}`, onClick: () => removePair(p),
            }) },
          ],
          rows: [],
          empty: ui.emptyState({ compact: true, icon: "keyboard", title: "Все клавиши на своих местах",
            text: "Переназначьте действие в таблице выше — здесь появятся пары, которые уйдут в рантайм." }),
        });
        const copy = ui.iconButton({
          icon: "copy", label: "Скопировать список",
          onClick: async () => {
            try {
              await navigator.clipboard.writeText(state.remap.text);
              ctx.toast("Список скопирован", "ok");
            } catch (err) {
              ctx.toast(`Не удалось скопировать: ${err.message || err}`, "bad");
            }
          },
        });
        const paste = ui.input({
          placeholder: "Например: X:Space,Space:None", mono: true, block: true, maxLength: 4000,
          ariaLabel: "Список переназначений текстом", onEnter: (text) => applyText(text).catch(ui.report),
        });
        const pasteButton = ui.button({ label: "Проверить и применить", icon: "check",
          onClick: () => applyText(paste.getValue()) });
        watch((s) => {
          textEl.textContent = s.remap.text || "пусто";
          textEl.classList.toggle("is-empty", !s.remap.text);
          copy.setDisabled(!s.remap.text);
          table.setRows(s.remap.pairs);
          const chips = [];
          for (const [a, b] of s.remap.swaps) {
            chips.push(ui.chip({ label: `${capText(a)} ⇄ ${capText(b)}`, icon: "swap", tone: "info",
              title: `${keyLabel(a)} и ${keyLabel(b)} поменялись местами` }));
          }
          for (const item of s.remap.shared) {
            chips.push(ui.chip({ label: `${item.keys.map(capText).join(" и ")}: ${meaningsOf(item.action)}`,
              icon: "layers", tone: "warn", title: "Несколько клавиш делают одно и то же: так можно, просто имейте в виду" }));
          }
          flags.replaceChildren(...chips);
          flags.hidden = !chips.length;
          notes.replaceChildren(...s.remap.warnings.map((text) => h("p", { class: "ctl-note", "data-tone": "warn" },
            ui.icon("alert"), h("span", {}, text))));
        });
        return ui.card({
          title: "Список переназначений", icon: "list",
          subtitle: "LEONIDA_KBM_REMAP — в таком виде переназначение уходит в рантайм",
          actions: copy,
        }, textEl, flags, notes, table, ui.field({
          label: "Вставить список", stack: true,
          hint: "Пары «клавиша:как какая» через запятую, None — «ничего». Заменит весь текущий список; перед "
            + "сохранением покажем, что изменится.",
          control: h("div", { class: "ctl-paste" }, paste, pasteButton),
        }));
      }

      function changeItems(result) {
        const items = result.changes.map((c) => `${capText(c.key)}: было «${c.before_text}», станет «${c.after_text}»`);
        for (const lost of result.lost) {
          items.push(`Без клавиши останется: ${lost.text}`);
        }
        return items;
      }

      async function removePair(pair) {
        const pairs = state.remap.pairs.filter((p) => p.from !== pair.from);
        const check = await post("/api/controls/remap", { pairs, dry_run: true });
        const sure = await ctx.confirm({
          title: `Убрать пару ${pair.from}:${pair.to}?`,
          text: `${keyLabel(pair.from)} снова будет сама собой.`,
          items: changeItems(check.result), confirmLabel: "Убрать",
        });
        if (sure) {
          await post("/api/controls/remap", { pairs });
          ctx.toast("Пара убрана", "ok");
        }
      }

      async function applyText(text) {
        const check = await post("/api/controls/remap", { text: String(text || ""), dry_run: true });
        const items = changeItems(check.result);
        if (!items.length) {
          ctx.toast("Этот список ничего не меняет", "info");
          return;
        }
        const sure = await ctx.confirm({
          title: "Применить этот список?",
          text: check.result.warnings.length ? check.result.warnings.join("\n\n") : "Вот что изменится:",
          items, confirmLabel: "Применить",
        });
        if (sure) {
          await post("/api/controls/remap", { text: String(text || "") });
          ctx.toast("Список переназначений сохранён", "ok");
        }
      }

      // ---------------------------------------------------------------- the rebinding dialog

      function rebindFlow(row, context, { also }) {
        const does = row[context].does;
        const current = () => state.bindings[row.key] || [];
        const dialog = ui.modal({
          title: also ? `Ещё одна клавиша: ${does}` : `Переназначить: ${does}`,
          icon: "keyboard", size: "l", body: [], class: "page-controls-dialog",
        });
        openDialog = dialog;
        const footer = h("div", { class: "modal__footer" });
        dialog.el.append(footer);
        let detach = () => {};

        // Side buttons of the mouse go back and forward in a browser: not while the dialog is open.
        const guard = (event) => {
          if (event.button === 3 || event.button === 4) {
            event.preventDefault();
          }
        };
        window.addEventListener("mouseup", guard, true);
        window.addEventListener("mousedown", guard, true);
        window.addEventListener("auxclick", guard, true);

        const both = h("p", { class: "ctl-both" },
          h("span", {}, `${CONTEXT_WORD.foot}: `), h("strong", {}, row.foot ? row.foot.does : "ничего"),
          h("span", {}, `; ${CONTEXT_WORD.vehicle.toLowerCase()}: `),
          h("strong", {}, row.vehicle ? row.vehicle.does : "ничего"), h("span", {}, "."));

        function captureStage(message) {
          detach();
          const keys = current();
          const status = h("p", { class: "ctl-capture__msg", role: "status", "aria-live": "polite" }, message || "");
          const pad = h("div", {
            class: "ctl-capture__pad", tabindex: "0", role: "button",
            "aria-label": "Нажмите клавишу или кнопку мыши; Esc — отмена, Shift+Tab — к списку клавиш",
          },
          h("div", { class: "ctl-capture__icons", "aria-hidden": "true" }, ui.icon("keyboard"), ui.icon("mouse")),
          h("div", { class: "ctl-capture__big" }, "Нажмите клавишу"),
          h("div", { class: "ctl-capture__small" },
            "или щёлкните здесь нужной кнопкой мыши · Esc — отмена · Shift+Tab — к списку"));
          let pending = null;
          const onKeyDown = (event) => {
            if (event.code === "Escape" || event.key === "Escape") {
              event.preventDefault();
              dialog.close(undefined);
              return;
            }
            if (event.code === "Tab" && event.shiftKey) {
              pending = null;
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            if (event.repeat) {
              return;
            }
            if (isModifier(event)) {
              pending = keyNameOf(event, schema);
              return;
            }
            pending = null;
            const name = keyNameOf(event, schema);
            if (name) {
              choose(name);
            } else {
              status.textContent = `Эту клавишу (${event.code || event.key || "без имени"}) рантайм не различает. `
                + "Выберите другую или возьмите из списка.";
            }
          };
          const onKeyUp = (event) => {
            event.preventDefault();
            if (pending && keyNameOf(event, schema) === pending) {
              const name = pending;
              pending = null;
              choose(name);
            }
          };
          const onMouseDown = (event) => {
            event.preventDefault();
            pad.focus();
            const name = mouseNameOf(event, schema);
            if (name) {
              choose(name);
            }
          };
          const stop = (event) => event.preventDefault();
          pad.addEventListener("keydown", onKeyDown);
          pad.addEventListener("keyup", onKeyUp);
          pad.addEventListener("mousedown", onMouseDown);
          pad.addEventListener("contextmenu", stop);
          pad.addEventListener("auxclick", stop);
          detach = () => {
            pad.removeEventListener("keydown", onKeyDown);
            pad.removeEventListener("keyup", onKeyUp);
            pad.removeEventListener("mousedown", onMouseDown);
          };

          const list = ui.select({
            placeholder: "Выберите клавишу", block: true, ariaLabel: "Клавиша из списка",
            options: schema.keys.map((k) => ({
              value: k.name,
              label: k.ru ? `${k.cap} (${k.ru})` : (k.cap === k.label ? k.label : `${k.cap} — ${k.label}`),
              hint: groupOf.get(k.name),
            })),
            onChange: (name) => choose(name),
          });

          dialog.body.replaceChildren(
            h("div", { class: "ctl-now" }, h("span", { class: "muted" }, also ? "Сейчас на клавишах:" : "Сейчас:"),
              keys.length ? keys.map((k) => cap(k)) : ui.badge("нет клавиши", "warn")),
            both, pad, status,
            ui.field({ label: "Или выберите из списка", hint: "Для Esc, F11 и клавиш, которые перехватывает Windows.",
              control: list, stack: true }));
          put(footer,
            also || !keys.length ? null : ui.button({
              label: "Оставить без клавиши", icon: "x", kind: "danger",
              onClick: () => previewStage(null),
            }),
            h("span", { class: "grow" }),
            ui.button({ label: "Отмена", kind: "ghost", onClick: () => dialog.close(undefined) }));
          requestAnimationFrame(() => pad.focus());
        }

        async function choose(name) {
          await previewStage(name);
        }

        async function previewStage(name) {
          detach();
          detach = () => {};
          dialog.body.replaceChildren(ui.spinner({ label: "Считаем, что изменится…" }));
          footer.replaceChildren();
          const payload = name === null
            ? { action: row.key, dry_run: true }
            : { action: row.key, context, key: name, also, dry_run: true };
          let check;
          try {
            check = await post(name === null ? "/api/controls/unbind" : "/api/controls/bind", payload);
          } catch (err) {
            captureStage(err.message);
            return;
          }
          const result = check.result;
          const parts = [];
          parts.push(h("div", { class: "ctl-chosen" },
            name === null ? ui.badge("без клавиши", "warn") : cap(name, { big: true }),
            ui.icon("arrow-right"), h("span", { class: "ctl-chosen__does" }, does)));
          if (!result.changes.length) {
            parts.push(ui.banner({ kind: "info", title: "Ничего не меняется",
              text: "Эта клавиша уже делает это действие." }));
          } else {
            parts.push(h("p", { class: "muted" }, result.changes.length > 1
              ? "Изменится вот что (переназначение — это таблица клавиш, поэтому меняется и соседняя):"
              : "Изменится вот что:"));
            parts.push(h("ul", { class: "ctl-changes" }, result.changes.map((c) => h("li", { class: "ctl-change" },
              cap(c.key),
              h("div", {},
                h("div", { class: "ctl-change__was" }, `было: ${c.before_text}`),
                h("div", { class: "ctl-change__now" }, `станет: ${c.after_text}`))))));
          }
          for (const lost of result.lost) {
            parts.push(ui.banner({ kind: "warn", title: "Останется без клавиши", text: lost.text }));
          }
          if (result.warnings.length) {
            parts.push(h("div", { class: "ctl-notes" }, result.warnings.map((text) => h("p", {
              class: "ctl-note", "data-tone": "warn" }, ui.icon("alert"), h("span", {}, text)))));
          }
          dialog.body.replaceChildren(...parts);
          const save = ui.button({
            label: "Сохранить", icon: "check", kind: "primary", disabled: !result.changes.length,
            onClick: async () => {
              const final = { ...payload };
              delete final.dry_run;
              await post(name === null ? "/api/controls/unbind" : "/api/controls/bind", final);
              ctx.toast(name === null ? `«${does}» теперь без клавиши` : `«${does}» — ${capText(name)}`, "ok");
              dialog.close(true);
            },
          });
          footer.replaceChildren(
            ui.button({ label: "Другая клавиша", icon: "arrow-left", kind: "ghost", onClick: () => captureStage() }),
            h("span", { class: "grow" }),
            ui.button({ label: "Отмена", kind: "ghost", onClick: () => dialog.close(undefined) }),
            save);
          requestAnimationFrame(() => save.focus());
        }

        captureStage();
        dialog.open().then(() => {
          detach();
          window.removeEventListener("mouseup", guard, true);
          window.removeEventListener("mousedown", guard, true);
          window.removeEventListener("auxclick", guard, true);
          if (openDialog === dialog) {
            openDialog = null;
          }
          const back = el.querySelector(`[data-ctl-focus="${also ? "add" : "rebind"}-${CSS.escape(row.key)}"]`);
          if (back && (!document.activeElement || document.activeElement === document.body)) {
            back.focus();
          }
        });
      }

      // ---------------------------------------------------------------- gamepads

      function gamepadTab(panel) {
        const slots = h("div", { class: "ctl-slots" }, ui.skeleton({ lines: 2 }));
        const checked = h("p", { class: "ctl-small" });
        const sony = h("p", { class: "ctl-note" }, ui.icon("info"), h("span", {}));
        let busy = false;
        async function scan() {
          if (busy) {
            return;
          }
          busy = true;
          try {
            const d = await api.get("/api/controls/devices");
            if (ctx.signal.aborted) {
              return;
            }
            sony.lastChild.textContent = d.sony;
            if (!d.available) {
              slots.replaceChildren(ui.emptyState({ compact: true, icon: "gamepad", title: "XInput недоступен",
                text: d.reason }));
            } else {
              slots.replaceChildren(...d.slots.map((s) => h("div", {
                class: "ctl-slot", "data-on": s.connected ? "" : null },
              h("div", { class: "ctl-slot__head" }, ui.icon("gamepad"), h("span", { class: "ctl-slot__name" },
                `Слот ${s.slot}`)),
              s.connected ? ui.badge("подключён", "ok") : ui.badge("пусто"))));
            }
            checked.textContent = `Проверено в ${fmt.time(d.checked)}. Пока вкладка открыта, проверяется каждые 2 с.`;
          } catch (err) {
            slots.replaceChildren(ui.banner({ kind: "bad", title: "Не удалось опросить XInput", text: err.message }));
          } finally {
            busy = false;
          }
        }
        tabHooks.set("gamepad", scan);
        ctx.every(2000, () => {
          if (tabsEl.getValue() === "gamepad" && !document.hidden) {
            scan();
          }
        });
        scan();

        const found = ui.card({
          title: "Подключённые геймпады", icon: "gamepad",
          subtitle: "XInput, слоты 1–4: геймпады Xbox и всё, что выдаёт себя за них",
          actions: ui.iconButton({ icon: "refresh", label: "Проверить снова", onClick: scan }),
        }, slots, sony, checked);

        const onePad = ui.field({
          label: "Все устройства — один игрок",
          hint: "Клавиатура и все геймпады управляют одним игроком, и какое устройство в руках, рантайм понимает сам. "
            + "Выключено: каждый геймпад — отдельное устройство, а клавиатура работает, только пока геймпадов нет.",
          control: withReset(optionToggle("one_pad"), "one_pad", "вкл."),
        });
        const how = ui.card({ title: "Геймпад в игре", icon: "sliders",
          subtitle: "Xbox, DualSense и DualShock 4 работают без настройки" },
        onePad,
        ui.field({ label: "Переназначение кнопок геймпада",
          control: ui.unavailable("рантайм передаёт кнопки геймпада игре как есть; переназначаются только клавиши "
            + "клавиатуры и мыши") }),
        ui.field({ label: "Вибрация",
          control: ui.unavailable("в рантайме нет выключателя вибрации: команды игры идут на геймпад как есть") }),
        ui.field({ label: "Значки кнопок на экране",
          hint: "Набор значков — Xbox, PlayStation или клавиатура — выбирается в соседней вкладке.",
          control: ui.button({ label: "Подсказки кнопок", iconRight: "arrow-right", kind: "ghost", size: "s",
            onClick: () => {
              tabsEl.select("prompts");
              ctx.setRoute(["prompts"]);
            } }) }));

        const padRows = Object.entries(schema.pad).map(([id, p]) => ({ id, ...p }));
        const padTable = ui.card({
          title: "Кнопки геймпада в игре", icon: "list",
          subtitle: "По записям участника проекта о раскладке Xbox; в этой сборке не измерялось",
        }, ui.table({
          dense: true, caption: "Кнопки геймпада",
          columns: [
            { key: "button", label: "Кнопка", nowrap: true, render: (r) => h("span", { class: "ctl-padcell__button" },
              r.button) },
            { key: "foot", label: "Пешком" },
            { key: "vehicle", label: "В транспорте" },
          ],
          rows: padRows,
        }));

        panel.append(ui.grid({ min: "26rem" }, found, how), padTable);
      }

      // ---------------------------------------------------------------- button prompts

      function promptsTab(panel) {
        const family = optionSegmented("prompts", [
          { value: "auto", label: "По устройству" }, { value: "keyboard", label: "Клавиатура" },
          { value: "xbox", label: "Xbox" }, { value: "playstation", label: "PlayStation" },
        ], "Набор подсказок");
        const familyField = ui.field({
          label: "Какие значки показывать",
          hint: "«По устройству»: подсказки следуют за тем, чем вы играете, — клавиатурой и мышью, геймпадом Xbox "
            + "или Sony. Остальные варианты закрепляют один набор.",
          control: withReset(family, "prompts", "по устройству"),
          stack: true,
        });
        const liveToggle = optionToggle("prompts_live");
        const liveField = ui.field({
          label: "Менять значки на лету",
          badges: [ui.badge("экспериментально", "warn")],
          hint: "Без этого игра выбирает набор один раз, примерно через 3 с после старта, по устройству в руках. "
            + "С ним набор PlayStation и клавиатуры переключается при смене устройства во время игры. В игре "
            + "проверено, что рантайм записывает смену, но видимая смена значка ещё не подтверждена.",
          control: withReset(liveToggle, "prompts_live", "вкл."),
        });
        watch((s) => {
          const forced = s.options.prompts !== "auto";
          liveToggle.setDisabled(forced);
          liveField.setDisabled(forced);
          liveField.setNote(forced ? { text: "Действует, только когда выбрано «По устройству».", icon: "info" }
            : null);
        });
        const choose = ui.card({ title: "Набор значков", icon: "eye" }, familyField, liveField,
          h("p", { class: "ctl-note" }, ui.icon("info"), h("span", {}, "Значки не знают о переназначенных клавишах: "
            + "игра показывает клавиши раскладки по умолчанию.")));

        const files = h("div", {}, ui.skeleton({ lines: 3 }));
        async function look() {
          try {
            const d = await api.get("/api/controls/glyphs");
            if (ctx.signal.aborted) {
              return;
            }
            const built = d.builds.filter((b) => b.exe);
            if (!built.length) {
              files.replaceChildren(ui.emptyState({ compact: true, icon: "package", title: "Рантайм ещё не собран",
                text: "Значки ищутся рядом с leonida.exe, а его пока нет ни в одной сборке." }));
              return;
            }
            files.replaceChildren(...built.map((b) => h("div", { class: "ctl-build" },
              h("h4", { class: "ctl-group__title" }, `Сборка ${b.build}`),
              ui.table({
                dense: true, caption: `Файлы значков сборки ${b.build}`,
                columns: [
                  { key: "title", label: "Набор" },
                  { key: "found", label: "Файл", render: (m) => (m.found
                    ? h("span", { class: "mono selectable ctl-path", title: m.found }, fmt.path(m.found, 70))
                    : ui.badge("не собран", "warn")) },
                ],
                rows: b.movies,
              }))));
          } catch (err) {
            files.replaceChildren(ui.banner({ kind: "bad", title: "Не удалось проверить файлы значков",
              text: err.message }));
          }
        }
        look();
        const filesCard = ui.card({
          title: "Файлы значков", icon: "file",
          subtitle: "Свои значки игра берёт только для Xbox; остальные наборы собираются на этом ПК",
          actions: ui.iconButton({ icon: "refresh", label: "Проверить снова", onClick: look }),
        }, files, h("p", { class: "ctl-small" }, "Рантайм ищет их рядом с leonida.exe и в шести папках выше. Без "
          + "файла нужного набора игра показывает свои значки Xbox."));

        panel.append(ui.grid({ min: "26rem" }, choose, filesCard));
      }
    }

    start();
    return () => {
      for (const fn of cleanups) {
        try {
          fn();
        } catch (err) {
          // a chart that is gone already
        }
      }
      if (openDialog) {
        openDialog.close(undefined);
      }
    };
  },
};
