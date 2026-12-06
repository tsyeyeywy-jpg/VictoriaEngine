// VICTORA Engine Launcher — page "Графика" (owner: GRAPHICS).
// The performance profiles, every graphics option of the start (backend/config.py's schema), what a start would run
// ("Что будет запущено") and the start script's own dry run. Changes are saved at once; a control whose change the
// launcher refuses goes back by itself (ui.js) and the refusal is shown as a toast with the launcher's own words.

// The words of the start script's "@leonida picture" line (the values in words: ctx.fmt.picture).
const DRY_KEYS = [
  ["console", "Консоль"], ["output", "Вывод"], ["render", "Рендер"], ["scale", "Масштаб рендера"],
  ["upscaler", "Масштабирование"], ["dynamic", "Динамическое разрешение"], ["cap", "Ограничение кадров"],
  ["sharpen", "Резкость"], ["title", "Набор настроек игры"], ["anisotropy", "Анизотропия"],
  ["raytracing", "Трассировка лучей"], ["cushion_mb", "Запас выделенной памяти"],
];

function capital(text) {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function cancelled() {
  // ui.report() ignores an error marked aborted: the control goes back without a toast.
  const err = new Error("Отменено.");
  err.aborted = true;
  return err;
}

export default {
  id: "graphics",
  title: "Графика",
  icon: "sliders",
  order: 20,

  async mount(el, ctx) {
    const { ui, fmt, api } = ctx;
    const { h } = ui;

    let schema = null;
    let state = null;
    let pending = 0;
    let reloadTimer = 0;
    let running = false;
    const fields = new Map();          // option id -> { option, field, control, signature }
    const profileCards = new Map();    // profile id -> refs

    // ---------------------------------------------------------------- the frame of the page

    const resetButton = ui.button({
      label: "Сбросить", icon: "undo", kind: "ghost",
      title: "Вернуть рекомендованный профиль и выключить диагностику",
      onClick: async () => {
        const ok = await ctx.confirm({
          title: "Сбросить настройки графики?",
          text: "Будет выбран рекомендованный профиль (для этой видеокарты или «Производительность»), «Свои "
            + "настройки» и диагностика будут забыты. Папки игры и данных не меняются.",
          danger: true, confirmLabel: "Сбросить",
        });
        if (!ok) {
          return;
        }
        apply(await api.post("/api/config/reset", { confirm: true }));
        ctx.toast("Настройки графики сброшены.", "ok");
      },
    });
    const header = ui.pageHeader({
      title: "Графика",
      subtitle: "Профили производительности и картинка игры. Всё сохраняется сразу и действует со следующего запуска.",
      actions: resetButton,
    });
    const envRow = h("div", { class: "gfx-env", "aria-label": "Что есть на этом ПК" });
    const banners = h("div", { class: "gfx-banners", "aria-live": "polite" });
    const body = h("div", { class: "gfx-body" }, ui.skeleton({ height: "14rem" }), ui.skeleton({ lines: 6 }));
    el.append(header, envRow, banners, body);

    // ---------------------------------------------------------------- loading

    async function load() {
      try {
        [schema, state] = await Promise.all([api.get("/api/config/schema"), api.get("/api/config/state")]);
      } catch (err) {
        body.replaceChildren(ui.banner({
          kind: "bad", title: "Настройки графики не загрузились", text: err.message,
          actions: ui.button({ label: "Повторить", icon: "refresh", size: "s", onClick: () => load() }),
        }));
        return;
      }
      build();
      apply(state);
    }

    function scheduleReload() {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(async () => {
        if (!schema) {
          return;
        }
        if (pending > 0) {
          scheduleReload();
          return;
        }
        try {
          apply(await api.get("/api/config/state"));
        } catch (err) {
          if (!err.aborted) {
            console.warn("graphics: state", err);
          }
        }
      }, 200);
    }

    async function saveOption(id, value, extra = {}) {
      pending += 1;
      try {
        const next = await api.post("/api/config/option", { id, value, ...extra });
        const before = state ? state.profile : null;
        apply(next);
        const notes = [];
        if (next.adjusted && next.adjusted.length) {
          notes.push(`также изменено: ${fmt.list(next.adjusted.map((a) => `${a.label} — ${a.value_label}`))}`);
        }
        if (before && before !== next.profile && next.profile === "custom") {
          notes.push("профиль теперь «Свои настройки»");
        }
        if (notes.length) {
          ctx.toast(notes.join("; ").replace(/^./, (c) => c.toUpperCase()) + ".", "info");
        }
        return next;
      } finally {
        pending -= 1;
      }
    }

    async function chooseProfile(id) {
      pending += 1;
      try {
        const next = await api.post("/api/config/profile", { id });
        apply(next);
        ctx.toast(`Профиль «${next.profile_name}» выбран.`, "ok");
      } finally {
        pending -= 1;
      }
    }

    // ---------------------------------------------------------------- building (once)

    function build() {
      fields.clear();
      profileCards.clear();
      body.replaceChildren(buildProfiles(), buildSettings(), buildBar());
    }

    // ---- profiles

    function buildProfiles() {
      const grid = ui.grid({ min: "22rem", class: "gfx-profiles" });
      for (const profile of schema.profiles) {
        grid.append(buildProfileCard(profile));
      }
      return ui.section({
        title: "Профили",
        description: "Профиль задаёт все настройки ниже. FPS профиля не обещается: на карточке — последний замер "
          + "с ним на этом ПК, только кадры сцены (заставки и меню не в счёт).",
      }, grid, buildQuick());
    }

    function buildProfileCard(profile) {
      const selectedBadge = ui.badge("Выбран", "accent");
      const recommendBadge = ui.badge("Рекомендуется для этой видеокарты", "ok");
      const badges = h("div", { class: "gfx-profile__badges" }, selectedBadge, recommendBadge);
      const summary = h("ul", { class: "gfx-profile__sets", "aria-label": "Что задаёт профиль" });
      const stat = ui.stat({
        label: "Последний замер", unit: "кадр/с", size: "l", tone: "gradient", value: null,
        why: "С этим профилем ещё не играли",
      });
      const reference = profile.reference ? h("p", { class: "gfx-profile__reference" }, profile.reference.text) : null;
      // (The reference of another evening stands only until this PC has a measured run of the profile.)
      const capSlot = h("div", { class: "gfx-profile__variant" });
      const choose = ui.button({
        label: "Выбрать", icon: "check", kind: "secondary", block: true,
        onClick: () => chooseProfile(profile.id),
      });
      const card = ui.card({
        title: profile.name, class: "gfx-profile", actions: null,
      },
      badges,
      h("p", { class: "gfx-profile__description" }, profile.description),
      summary, stat, reference, capSlot);
      card.dataset.profile = profile.id;
      card.body.append(h("div", { class: "gfx-profile__foot" }, choose));
      card.addEventListener("click", (event) => {
        if (event.target.closest("button, [role='radio'], [role='radiogroup'], a")) {
          return;
        }
        if (state && state.profile !== profile.id) {
          chooseProfile(profile.id).catch(ui.report);
        }
      });
      profileCards.set(profile.id, { profile, card, selectedBadge, recommendBadge, summary, stat, choose, capSlot,
        reference });
      return card;
    }

    function updateProfiles() {
      for (const [id, refs] of profileCards) {
        const selected = state.profile === id;
        refs.card.dataset.selected = selected ? "true" : "false";
        refs.selectedBadge.hidden = !selected;
        refs.recommendBadge.hidden = state.recommended !== id;
        refs.recommendBadge.title = state.recommended === id ? (state.recommended_reason || "") : "";
        refs.choose.setLabel(selected ? "Выбран" : "Выбрать");
        refs.choose.setDisabled(selected);
        refs.choose.setAttribute("aria-pressed", selected ? "true" : "false");

        let lines = refs.profile.summary || null;
        if (id === "custom") {
          lines = state.custom ? customSummary(state.custom) : null;
        } else if (id === state.profile) {
          lines = state.describe.summary;
        }
        refs.summary.replaceChildren(...(lines && lines.length
          ? lines.map((line) => h("li", {}, line))
          : [h("li", { class: "dim" }, "Пока ничего не изменено вручную")]));

        const run = state.measured && state.measured[id];
        const scene = run && run.scene;
        if (scene && Number.isFinite(scene.fps_average)) {
          const parts = [];
          if (Number.isFinite(scene.seconds)) {
            parts.push(`сцена ${fmt.duration(scene.seconds)}`
              + (Number.isFinite(scene.frames) ? `, ${fmt.count(scene.frames, "кадр", "кадра", "кадров")}` : ""));
          }
          if (Number.isFinite(scene.frame_ms_median)) {
            parts.push(`медиана кадра ${fmt.ms(scene.frame_ms_median)}`);
          }
          if (Number.isFinite(scene.fps_1_percent_low)) {
            parts.push(`1\u00a0% худших кадров ${fmt.fps(scene.fps_1_percent_low)}`);
          }
          if (Number.isFinite(run.fps_cap)) {
            parts.push(run.fps_cap ? `ограничение ${run.fps_cap} кадров/с` : "без ограничения кадров");
          }
          if (run.at) {
            parts.push(fmt.date(run.at));
          }
          refs.stat.set({ value: fmt.fps(scene.fps_average), hint: parts.join(" · ") });
        } else {
          refs.stat.set({ value: null, why: "С этим профилем ещё не играли: число появится после запуска" });
        }
        if (refs.reference) {
          refs.reference.hidden = Boolean(scene && Number.isFinite(scene.fps_average));
        }

        // The RTX 3060 profile's own frame caps, while it is the one chosen.
        const variants = refs.profile.variants && refs.profile.variants.fps_cap;
        if (variants && selected) {
          if (!refs.capControl) {   // made once and then updated, so that the keyboard focus stays on it
            const labelId = ui.uid("cap");
            refs.capControl = ui.segmented({
              size: "s", value: state.options.fps_cap,
              options: variants.map((v) => ({
                value: v, label: v ? String(v) : "нет",
                title: v === 20 ? "Самая ровная подача кадров" : v === 30 ? "Цель" : "Без ограничения",
              })),
              onChange: (v) => saveOption("fps_cap", v),
            });
            refs.capControl.setAttribute("aria-labelledby", labelId);
            refs.capSlot.replaceChildren(
              h("span", { class: "gfx-profile__variant-label", id: labelId }, "Ограничение кадров"), refs.capControl);
          } else {
            refs.capControl.setValue(state.options.fps_cap);
          }
        } else if (refs.capControl) {
          refs.capControl = null;
          refs.capSlot.replaceChildren();
        }
      }
    }

    function customSummary(custom) {
      const lines = [custom.console === "series-x" ? "Series X" : "Series S"];
      lines.push(custom.upscaler === "dlss" ? `DLSS «${optionLabel("dlss_mode", custom.dlss_mode)}»`
        : custom.upscaler === "stretch" ? "растяжение без сглаживания" : "апскейлер игры");
      lines.push(`набор игры «${fmt.titleSet(custom.title_graphics)}»`);
      lines.push(custom.fps_cap ? `до ${custom.fps_cap} кадров/с` : "без ограничения кадров");
      lines.push(`резкость ${fmt.num(custom.sharpen, 2, { trim: true })}`);
      return lines;
    }

    // ---- one click lighter

    let quickRow = null;
    function buildQuick() {
      quickRow = h("div", { class: "gfx-quick__actions" });
      return ui.card({
        tile: true, icon: "bolt", title: "Быстрее за один клик", class: "gfx-quick",
        subtitle: "Цель — 30 кадров/с. Кадр здесь упирается в поток процессора, который отправляет команды "
          + "отрисовки. Попробуйте лёгкий набор игры и меньшую дальность (на этом ПК их стоимость не измерена) и "
          + "проверьте результат на странице «Мониторинг».",
        actions: ui.button({ label: "Мониторинг", icon: "activity", kind: "ghost", size: "s",
          onClick: () => ctx.go("monitor") }),
      }, quickRow);
    }

    function updateQuick() {
      const items = [
        { label: "Профиль «Производительность»", active: state.profile === "performance",
          run: () => chooseProfile("performance") },
        { label: "Профиль «Лёгкая графика»", active: state.profile === "lite", run: () => chooseProfile("lite") },
        { label: "Дальность прорисовки 0,5", active: state.options.lod_scale === 0.5,
          run: () => saveOption("lod_scale", 0.5) },
        { label: "Трава 0,2", active: state.options.grass_lod === 0.2, run: () => saveOption("grass_lod", 0.2) },
      ];
      quickRow.replaceChildren(...items.map((item) => ui.button({
        label: item.label, icon: item.active ? "check" : "arrow-down", size: "s",
        kind: item.active ? "ghost" : "secondary", disabled: item.active,
        title: item.active ? "Уже выбрано" : "Применить",
        onClick: item.run,
      })));
    }

    // ---- the option groups

    function optionLabel(id, value) {
      const option = schema.options.find((o) => o.id === id);
      const item = option && option.values ? option.values.find((v) => v.value === value) : null;
      return item ? item.label : String(value);
    }

    function choiceItems(option) {
      const av = state.availability[option.id] || {};
      return option.values.map((item, index) => {
        const reason = av.values ? av.values[index] : null;
        let label = item.label;
        if (item.value === "set" && (option.title_key || av.set_label)) {
          label = `Как в наборе (${av.set_label || "значение файла игры"})`;
        }
        return {
          value: item.value, label, hint: reason || item.hint || undefined,
          disabled: Boolean(reason), title: reason || item.hint || undefined,
        };
      });
    }

    function makeControl(option) {
      const value = state.options[option.id];
      const av = state.availability[option.id] || {};
      const disabled = !av.available;
      if (option.kind === "toggle") {
        return ui.toggle({
          checked: Boolean(value), disabled,
          onChange: option.id === "ray_tracing" ? rayTracing : (on) => saveOption(option.id, on),
        });
      }
      if (option.kind === "slider") {
        return ui.slider({
          min: option.min, max: option.max, step: option.step, value, disabled,
          format: (v) => fmt.num(v, 2, { trim: true }),
          onChange: (v) => saveOption(option.id, v),
        });
      }
      if (option.kind === "choice" && option.control === "segmented") {
        return ui.segmented({
          options: choiceItems(option), value, disabled,
          onChange: (v) => saveOption(option.id, v),
        });
      }
      if (option.kind === "choice") {
        return ui.select({
          options: choiceItems(option), value, disabled,
          onChange: (v) => saveOption(option.id, v),
        });
      }
      const shown = state.info[option.id] || fmt.DASH;
      const numeric = /^[\d\s×,.–−-]+$/.test(shown);
      return h("div", { class: ["gfx-info", !numeric && "gfx-info--text"] }, numeric ? ui.num(shown) : shown);
    }

    async function rayTracing(on) {
      if (on) {
        const ok = await ctx.confirm({
          title: "Включить трассировку лучей?",
          text: "Это собственная трассировка лучей игры. На RTX 4060 Ti с ней было от 3 до 7 кадров в секунду, "
            + "она занимала до 4 ГБ видеопамяти дополнительно, а первая сборка шейдеров длилась несколько минут."
            + "\n\nНе входит ни в один профиль: профиль станет «Свои настройки».",
          danger: true, confirmLabel: "Включить",
        });
        if (!ok) {
          throw cancelled();
        }
      }
      return saveOption("ray_tracing", on, { confirmed: on });
    }

    function signature(option) {
      const av = state.availability[option.id] || {};
      return JSON.stringify([av.available, option.values ? choiceItems(option).map((i) => [i.label, i.disabled]) : 0]);
    }

    function makeField(option) {
      const badges = [];
      if (option.group === "experimental") {
        badges.push(ui.badge("измеряется", "info"));
      } else if (option.experimental) {
        badges.push(ui.badge("экспериментально", "warn"));
      }
      if (option.danger) {
        badges.push(ui.badge("очень тяжело", "bad"));
      }
      const control = makeControl(option);
      const field = ui.field({ label: option.label, hint: option.hint, badges, control });
      field.dataset.option = option.id;
      if (option.applies && option.kind !== "info") {
        field.querySelector(".field__text").append(h("p", { class: "gfx-applies" },
          h("span", { class: "visually-hidden" }, "Передаётся как "), option.applies));
      }
      fields.set(option.id, { option, field, control, signature: signature(option) });
      return field;
    }

    function remount(entry) {
      const fresh = makeControl(entry.option);
      const oldTarget = entry.control.control || entry.control;
      const target = fresh.control || fresh;
      for (const name of ["aria-labelledby", "aria-describedby"]) {
        const value = oldTarget.getAttribute && oldTarget.getAttribute(name);
        if (value && target.setAttribute && !target.hasAttribute("aria-label")) {
          target.setAttribute(name, value);
        }
      }
      const hadFocus = entry.control.contains(document.activeElement);
      entry.field.querySelector(".field__control").replaceChildren(fresh);
      entry.control = fresh;
      if (hadFocus && typeof target.focus === "function") {
        target.focus();
      }
    }

    function updateField(entry) {
      const { option, field } = entry;
      const av = state.availability[option.id] || {};
      const hide = av.hidden || (option.feature && !av.available);
      field.hidden = Boolean(hide);
      if (hide) {
        return;
      }
      const sig = signature(option);
      if (option.kind === "info") {
        entry.field.querySelector(".field__control").replaceChildren(makeControl(option));
      } else if (sig !== entry.signature) {
        entry.signature = sig;
        remount(entry);
      } else if (typeof entry.control.setValue === "function") {
        entry.control.setValue(option.kind === "toggle" ? Boolean(state.options[option.id]) : state.options[option.id]);
      }
      field.setDisabled(!av.available);
      if (!av.available && av.reason) {
        field.setNote({ text: `Недоступно: ${av.reason}.`, tone: null, icon: "lock" });
      } else if (av.note) {
        field.setNote(av.note);
      } else if (av.details) {
        field.setNote({ text: `Из d3d12\\docs\\switches.md: ${av.details}`, tone: null, icon: "info" });
      } else {
        field.setNote(null);
      }
    }

    let unavailableList = null;
    let unavailableCount = null;
    let groupCards = new Map();

    function buildSettings() {
      const columns = h("div", { class: "gfx-groups" });
      groupCards = new Map();
      for (const group of schema.groups) {
        if (group.id === "unavailable") {
          columns.append(buildUnavailable(group));
          continue;
        }
        const options = schema.options.filter((o) => o.group === group.id && o.kind !== "unavailable");
        if (!options.length) {
          continue;
        }
        const card = ui.card({ title: group.title, icon: group.icon, subtitle: group.description, class: "gfx-group" },
          ...options.map(makeField));
        card.dataset.group = group.id;
        groupCards.set(group.id, card);
        columns.append(card);
      }
      return ui.section({
        title: "Настройки",
        description: "Каждая настройка передаётся скрипту запуска явным ключом. «Экспериментально» — стоимость на этом "
          + "ПК ещё не измерена.",
      }, columns);
    }

    function buildUnavailable(group) {
      unavailableList = h("ul", { class: "gfx-unavail", id: ui.uid("unavail"), hidden: true });
      unavailableCount = ui.badge("0");
      const toggle = ui.button({
        label: "Показать", icon: "chevron-down", kind: "ghost", size: "s",
        onClick: () => {
          const open = unavailableList.hidden;
          unavailableList.hidden = !open;
          toggle.setLabel(open ? "Скрыть" : "Показать");
          toggle.setAttribute("aria-expanded", open ? "true" : "false");
        },
      });
      toggle.setAttribute("aria-expanded", "false");
      toggle.setAttribute("aria-controls", unavailableList.id);
      const card = ui.card({
        title: group.title, icon: group.icon, subtitle: group.description, class: "gfx-group gfx-group--unavailable",
        actions: [unavailableCount, toggle],
      }, unavailableList);
      card.dataset.group = group.id;
      return card;
    }

    function updateUnavailable() {
      const items = schema.options.filter((o) => {
        const av = state.availability[o.id] || {};
        return (o.kind === "unavailable" || o.feature) && !av.available && !av.hidden;
      });
      unavailableCount.textContent = String(items.length);
      unavailableList.replaceChildren(...items.map((o) => h("li", { class: "gfx-unavail__item" },
        ui.unavailable(state.availability[o.id].reason, { title: o.label }))));
    }

    function updateGroups() {
      for (const entry of fields.values()) {
        updateField(entry);
      }
      for (const [id, card] of groupCards) {
        const shown = [...card.body.querySelectorAll(".field")].some((f) => !f.hidden);
        card.hidden = !shown;
        if (id === "rt") {
          card.setTone(state.options.ray_tracing ? "bad" : null);
        }
      }
      updateUnavailable();
    }

    // ---- what a start would run

    let bar = null;
    function buildBar() {
      const chips = h("ul", { class: "gfx-bar__chips", "aria-label": "Картинка запуска" });
      const profileName = h("span", { class: "gfx-bar__profile" });
      const warnChip = h("span", { class: "gfx-bar__warn" });
      const cmdText = h("code", { class: "gfx-bar__cmd-text selectable", tabindex: "0",
        "aria-label": "Команда запуска" });
      const expand = ui.iconButton({
        icon: "chevron-down", label: "Показать команду целиком", size: "s",
        onClick: () => {
          const open = !bar.root.classList.contains("is-open");
          bar.root.classList.toggle("is-open", open);
          expand.setAttribute("aria-expanded", open ? "true" : "false");
          expand.setLabel(open ? "Свернуть команду" : "Показать команду целиком");
        },
      });
      expand.setAttribute("aria-expanded", "false");
      const copy = ui.iconButton({ icon: "copy", label: "Скопировать команду для PowerShell", size: "s", onClick: copyLine });
      const dry = ui.button({
        label: "Проверить без запуска", icon: "terminal", kind: "primary",
        title: "Скрипт запуска с -DryRun: печатает проверку памяти и все настройки, ничего не запускает",
        onClick: dryRun,
      });
      const root = h("div", { class: "gfx-bar", role: "region", "aria-label": "Что будет запущено" },
        h("div", { class: "gfx-bar__main" },
          h("div", { class: "gfx-bar__head" },
            h("h2", { class: "gfx-bar__title" }, "Что будет запущено"), profileName, warnChip,
            h("span", { class: "gfx-bar__tools" }, copy, expand)),
          chips,
          h("div", { class: "gfx-bar__cmd" }, cmdText)),
        h("div", { class: "gfx-bar__actions" }, dry));
      bar = { root, chips, profileName, warnChip, cmdText, copy, expand, dry };
      return root;
    }

    function updateBar() {
      const d = state.describe;
      bar.profileName.replaceChildren(ui.chip({ label: d.profile_name, icon: "sliders", tone: "accent" }));
      const out = `${fmt.resolution(d.render)} → ${fmt.resolution(d.output)}`;
      const items = [
        fmt.consoleName(d.console),
        capital(fmt.upscaler(d.upscaler)),
        d.dynamic_resolution && d.render_min ? `${fmt.resolution(d.render_min)}–${fmt.resolution(d.render)} → ${fmt.resolution(d.output)}` : out,
        d.fps_cap ? `до ${d.fps_cap} кадров/с` : "без ограничения кадров",
        `набор «${fmt.titleSet(d.title_graphics)}»`,
        `резкость ${fmt.num(d.sharpen, 2, { trim: true })}`,
        d.anisotropy_text || (d.anisotropy ? `анизотропия ${d.anisotropy}×` : "анизотропия как в файле игры"),
        d.fullscreen ? "во весь экран" : "в окне",
      ];
      if (d.ray_tracing) {
        items.push("трассировка лучей");
      }
      if (d.frame_generation) {
        items.push(d.frame_generation === "dlss" ? "генерация кадров DLSS" : "генерация кадров FSR 3");
      }
      if (Object.keys(d.title_set || {}).length) {
        items.push(`ключей игры: ${Object.keys(d.title_set).length}`);
      }
      bar.chips.replaceChildren(...items.map((text) => h("li", { class: "gfx-bar__chip" }, text)));
      const warnings = d.warnings || [];
      bar.warnChip.replaceChildren(warnings.length
        ? ui.chip({ label: fmt.count(warnings.length, "предупреждение", "предупреждения", "предупреждений"),
          icon: "alert", tone: "warn", onClick: () => banners.scrollIntoView({ block: "nearest", behavior: "smooth" }) })
        : "");
      const command = state.command || {};
      if (command.line) {
        bar.cmdText.textContent = command.line;
        bar.cmdText.classList.remove("is-error");
        bar.copy.setDisabled(false);
        bar.dry.setDisabled(false);
        bar.dry.title = state.can_run ? "Скрипт запуска с -DryRun: печатает проверку памяти и все настройки, "
          + "ничего не запускает" : "Режим просмотра: покажет команду, но не запустит скрипт";
      } else {
        bar.cmdText.textContent = command.error || "Команда не собрана.";
        bar.cmdText.classList.add("is-error");
        bar.copy.setDisabled(true);
        bar.dry.setDisabled(true);
      }
    }

    async function copyLine() {
      const line = state && state.command && state.command.line;
      if (!line) {
        return;
      }
      try {
        await navigator.clipboard.writeText(line);
      } catch {
        const area = h("textarea", { class: "visually-hidden", readonly: true });
        area.value = line;
        document.body.append(area);
        area.select();
        const ok = document.execCommand("copy");
        area.remove();
        if (!ok) {
          throw new Error("Буфер обмена недоступен: выделите команду и скопируйте её сами (Ctrl+C).");
        }
      }
      ctx.toast("Команда скопирована: её можно вставить в PowerShell.", "ok");
    }

    // ---- the dry run

    async function dryRun() {
      const answer = await api.post("/api/config/dry-run");
      // (The dialog lives outside .page-graphics: only the components' own classes style it.)
      const content = h("div", { class: "stack" });
      const commandBox = (line) => ui.logView({ lines: [line], label: "Команда запуска", tone: () => null });
      const dialog = ui.modal({
        title: "Проверка без запуска", icon: "terminal", size: "l", body: content,
        actions: [{ label: "Закрыть", kind: "secondary", value: true, autofocus: true }],
      });
      if (answer.preview) {
        content.append(
          ui.banner({ kind: "info", title: "Режим просмотра",
            text: "Лаунчер открыт с --no-run: скрипт не запускается. Вот что было бы выполнено." }),
          commandBox(answer.line || (answer.would_run || []).join(" ")));
        dialog.open();
        return;
      }
      const progress = ui.progress({ label: "Скрипт запуска проверяет настройки", text: "" });
      content.append(progress, commandBox(answer.line || ""));
      dialog.open();
      const job = await ctx.trackJob(answer.job, (j) => {
        if (j && j.text) {
          progress.set({ text: j.text });
        }
      });
      content.replaceChildren(...dryResult(job, answer));
    }

    function dryResult(job, answer) {
      const commandBox = (line) => ui.logView({ lines: [line], label: "Команда запуска", tone: () => null });
      if (job.state !== "done" || !job.result) {
        return [ui.banner({
          kind: "bad", title: job.state === "cancelled" ? "Проверка отменена" : "Проверка не удалась",
          text: job.error || "Задание не закончилось как должно.",
        }), commandBox(answer.line || "")];
      }
      const r = job.result;
      const parts = [];
      if (r.ok) {
        parts.push(ui.banner({ kind: "ok", title: "Скрипт принял настройки",
          text: r.summary || "Игра запустилась бы с ними (ничего не запускалось)." }));
      } else {
        parts.push(ui.banner({ kind: "bad", title: `Скрипт отказал (код ${r.code})`,
          text: (r.lines || []).filter((l) => l.trim() && !l.startsWith("LEONIDA_")).slice(-3).join(" ")
            || "Подробности — в выводе ниже." }));
      }
      if (r.picture) {
        const mismatch = compare(r.picture, state.describe);
        if (mismatch.length) {
          parts.push(ui.banner({ kind: "warn", title: "Скрипт понял настройки не так, как показывает лаунчер",
            text: mismatch.join("; ") }));
        }
        parts.push(ui.kv(DRY_KEYS.filter(([key]) => r.picture[key] !== undefined)
          .map(([key, label]) => [label, pictureValue(key, r.picture[key])])));
      }
      if (r.memory && r.memory.length) {
        parts.push(h("h3", { class: "card__title" }, "Проверка памяти"),
          ui.logView({ lines: r.memory, label: "Проверка памяти", nowrap: true }));
      }
      const count = Object.keys(r.settings || {}).length;
      const all = ui.logView({ lines: r.lines || [], label: "Весь вывод скрипта", nowrap: true });
      const details = h("details", {},
        h("summary", { class: "link" }, `Весь вывод скрипта (${fmt.count((r.lines || []).length, "строка", "строки", "строк")}, `
          + `${fmt.count(count, "переменная", "переменные", "переменных")} LEONIDA_*)`), all);
      parts.push(details);
      return parts;
    }

    function pictureValue(key, value) {
      const words = fmt.picture(key, value);
      return key === "upscaler" ? capital(words) : words;
    }

    function compare(picture, d) {
      const out = [];
      const want = {
        console: d.console, upscaler: d.upscaler, title: d.title_graphics,
        output: `${d.output[0]}x${d.output[1]}`, render: `${d.render[0]}x${d.render[1]}`,
        cap: d.fps_cap ? String(d.fps_cap) : "none", anisotropy: d.anisotropy_arg || "title",
        raytracing: d.ray_tracing ? "on" : "off",
      };
      for (const [key, value] of Object.entries(want)) {
        if (picture[key] !== undefined && picture[key] !== value) {
          const label = (DRY_KEYS.find(([k]) => k === key) || [key, key])[1];
          out.push(`${label}: скрипт — ${pictureValue(key, picture[key])}, лаунчер — ${pictureValue(key, value)}`);
        }
      }
      return out;
    }

    // ---------------------------------------------------------------- applying a state

    function updateEnv() {
      const env = state.env || {};
      const chips = [
        ui.chip({ icon: "gpu", label: env.card || "Видеокарта ещё не определена",
          title: env.card ? "Видеокарта, на которой запускается игра" : "Сведения о ПК ещё собираются" }),
        ui.chip({ icon: env.dlss_reason ? "alert" : "check", tone: env.dlss_reason ? "warn" : "ok",
          label: env.dlss_reason ? "DLSS недоступен" : "DLSS готов", title: env.dlss_reason || "Файлы NVIDIA и сборка с DLSS на месте" }),
        ui.chip({ icon: "memory", label: Number.isFinite(env.ram_gb) ? `ОЗУ ${fmt.num(env.ram_gb, 0)} ГБ` : "ОЗУ —" }),
        ui.chip({ icon: "package", label: `Сборка ${env.build || "diag"}`,
          title: env.play_build ? "Есть и сборка play" : "Сборки play нет" }),
      ];
      envRow.replaceChildren(...chips);
    }

    function updateBanners() {
      const list = [];
      if (running || state.running) {
        list.push(ui.banner({ kind: "info", title: "Игра запущена",
          text: "Изменения сохранятся и подействуют при следующем запуске." }));
      }
      for (const warning of state.describe.warnings || []) {
        list.push(ui.banner({ kind: /недоступен|нехватк|Series X берёт/.test(warning) ? "warn" : "info", text: warning }));
      }
      banners.replaceChildren(...list);
    }

    function apply(next) {
      if (!next || !schema) {
        return;
      }
      state = next;
      updateEnv();
      updateBanners();
      updateProfiles();
      updateQuick();
      updateGroups();
      updateBar();
    }

    // ---------------------------------------------------------------- events

    ctx.on("changed", (data) => {
      if (!data || !data.module || data.module === "config") {
        scheduleReload();
      }
    });
    ctx.on("run", (data) => {
      const now = Boolean(data && data.running);
      if (now !== running) {
        running = now;
        if (state) {
          updateBanners();
        }
        scheduleReload();
      }
    });
    ctx.on("connection", (data) => {
      if (data && data.state === "open") {
        scheduleReload();
      }
    });

    await load();
    return () => {
      clearTimeout(reloadTimer);
    };
  },
};
