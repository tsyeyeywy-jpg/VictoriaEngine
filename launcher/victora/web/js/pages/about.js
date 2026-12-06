// VICTORA Engine Launcher — page "О лаунчере" (owner: SETTINGS).
// The emblem and wordmark, the versions (launcher, the checkout's commit, the runtime's builds), what the launcher is
// and is not, the credits (read at run time from d3d12/README.md and the core's ABOUT) and the licence (the
// repository's LICENSE, shown in a dialog). Links are shown as text to copy: the launcher's window opens nothing
// outside itself. The backend is backend/appearance.py: GET /api/appearance/about and /api/appearance/licence.

const BUILD_NAMES = { play: "Игровая сборка (play)", diag: "Диагностическая сборка (diag)" };
const FEATURE_NAMES = { dlss: "DLSS", diagnostics: "диагностика", mimalloc: "mimalloc" };

export default {
  id: "about",
  title: "О лаунчере",
  icon: "info",
  order: 100,
  mount(el, ctx) {
    const { ui, fmt, api } = ctx;
    const { h } = ui;

    el.append(ui.pageHeader({
      title: "О лаунчере",
      subtitle: "Версии, авторы и лицензия. Неофициальный проект.",
    }));
    const host = h("div", { class: "about" },
      ui.card({}, ui.skeleton({ height: "9rem" })), ui.card({}, ui.skeleton({ lines: 5 })));
    el.append(host);

    async function copy(text) {
      try {
        await navigator.clipboard.writeText(text);
        ctx.toast("Скопировано.", "ok", { timeout: 2500 });
      } catch {
        ctx.toast("Не удалось скопировать: выделите текст и нажмите Ctrl+C.", "warn");
      }
    }

    function copyable(text, label) {
      return h("span", { class: "about-copy" },
        h("span", { class: "about-copy__text mono selectable" }, text),
        ui.iconButton({ icon: "copy", label: label || "Скопировать", size: "s", onClick: () => copy(text) }));
    }

    function hero(info) {
      const launcher = info.launcher;
      return ui.card({ class: "about-hero" },
        h("div", { class: "about-hero__art" },
          h("img", { class: "about-hero__logo", src: "/img/logo.svg", alt: "", draggable: "false" })),
        h("div", { class: "about-hero__text" },
          h("img", { class: "about-hero__word", src: "/img/wordmark.svg", alt: "VICTORA Engine", draggable: "false" }),
          h("p", { class: "about-hero__name" }, `${launcher.name} `, ui.num(launcher.version)),
          h("p", { class: "about-hero__lead" }, info.unofficial),
          h("div", { class: "about-hero__chips" },
            ui.chip({ label: info.licence.id, icon: "shield-check", tone: "accent" }),
            ui.chip({ label: "Без интернета (кроме файлов DLSS по кнопке)", icon: "wifi-off",
              title: "Единственная загрузка — файлы DLSS с GitHub NVIDIA, по кнопке на странице «Инструменты»" }),
            ui.chip({ label: "Без файлов игры", icon: "lock" }),
            ui.chip({ label: "Только 127.0.0.1", icon: "shield" }))));
    }

    function featureChips(features) {
      if (!features || !features.length) {
        return h("span", { class: "muted" }, "состав сборки не записан");
      }
      return h("span", { class: "about-features" },
        features.map((name) => ui.badge(FEATURE_NAMES[name] || name, name === "dlss" ? "ok" : null)));
    }

    function versions(info) {
      const core = info.core;
      const commit = core.commit
        ? h("span", {}, copyable(core.commit, "Скопировать коммит"),
          core.commit_date ? h("span", { class: "muted" }, ` от ${core.commit_date}`) : null)
        : null;
      const builds = core.builds.map((build) => [
        BUILD_NAMES[build.name] || build.name,
        build.present
          ? h("span", { class: "about-build" },
            h("span", {}, `собрана ${fmt.date(build.built)} · ${fmt.bytes(build.size)}`),
            featureChips(build.features))
          : h("span", { class: "muted" }, "не собрана"),
        build.exe,
      ]);
      return ui.card({ title: "Версии", icon: "package" },
        ui.kv([
          ["Лаунчер", h("span", {}, "VICTORA Engine Launcher ", ui.num(info.launcher.version))],
          ["Рантайм", core.name],
          ["Коммит репозитория", commit, core.commit ? null : "git не ответил: не репозиторий или git не установлен"],
          ...builds,
          ["Файлы DLSS NVIDIA", core.dlss_files
            ? h("span", { class: "text-ok" }, "на месте")
            : h("span", { class: "text-warn" }, "нет: их можно скачать на странице «Инструменты»"), core.dlss_path],
          ["Манифест пакета", core.package ? `game\\xbox-${core.package}.json` : null,
            core.package ? "размеры и SHA-256 файлов вашей копии, без содержимого игры" : "манифеста нет"],
          ["Python", info.launcher.python],
          ["Система", info.launcher.platform],
        ]));
    }

    function whatItIs(info) {
      return ui.card({ title: "Что это и чего здесь нет", icon: "shield-check" },
        h("ul", { class: "about-list" }, info.what_it_is.map((line) => h("li", {}, line))),
        ui.banner({ kind: "info", title: "Неофициальный проект", text: info.unofficial }));
    }

    function creditItem(item) {
      return h("li", { class: "about-credit" },
        h("p", { class: "about-credit__text" }, item.text),
        item.links.length
          ? h("div", { class: "about-credit__links" },
            item.links.map((link) => copyable(link.url, `Скопировать адрес: ${link.text}`)))
          : null);
    }

    function credits(info) {
      const list = info.credits;
      const body = list.length
        ? h("ul", { class: "about-credits" }, list.map(creditItem))
        : ui.emptyState({ icon: "heart", title: "Список авторов не прочитан",
          text: "В README.md и d3d12\\README.md не нашлось раздела Credits.", compact: true });
      return ui.card({
        title: "Авторы и благодарности",
        subtitle: "Лаунчер стоит на работе этих людей и проектов. Текст взят из README.md и d3d12\\README.md "
          + "репозитория (на английском, как там).",
        icon: "heart",
      }, body,
      h("p", { class: "about-note" },
        "Ссылки не открываются из окна лаунчера: скопируйте адрес и откройте его в браузере."));
    }

    async function showLicence() {
      const data = await api.get("/api/appearance/licence");
      // The dialog lives outside .page-about (it is put on <body>), so its few looks are set here, from tokens.
      const text = h("pre", {
        class: "mono selectable", tabindex: "0", "aria-label": "Текст лицензии",
        style: { margin: "0", whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: "var(--text-2)",
          fontSize: "var(--text-s)", lineHeight: "1.5" },
      }, data.text);
      await ui.modal({
        title: `Лицензия: ${data.id}`,
        icon: "file-text",
        size: "xl",
        body: [h("p", { class: "muted" }, `Файл ${data.file} из корня репозитория, без изменений.`), text],
        actions: [{ label: "Закрыть", kind: "primary", value: true, autofocus: true }],
      }).open();
    }

    function licence(info) {
      const lic = info.licence;
      return ui.card({
        title: "Лицензия",
        icon: "file-text",
        actions: lic.present
          ? ui.button({ label: "Текст лицензии", icon: "file-text", kind: "primary", onClick: showLicence })
          : null,
      },
      h("p", { class: "about-text" }, lic.notice),
      lic.present ? null : ui.banner({ kind: "warn", text: "Файла LICENSE нет в корне репозитория." }),
      ui.kv([
        ["Лицензия", lic.id],
        ["Документация", h("span", {}, info.docs.map((doc, i) => [i ? ", " : "", h("span", { class: "mono" }, doc)]))],
        ["Настройки лаунчера", h("span", {}, info.launcher.settings_files.map((file, i) =>
          [i ? ", " : "", h("span", { class: "mono" }, file)]))],
      ]));
    }

    async function start() {
      try {
        const info = await api.get("/api/appearance/about");
        if (ctx.signal.aborted) {
          return;
        }
        host.replaceChildren(
          hero(info),
          ui.grid({ min: "28rem" }, versions(info), whatItIs(info)),
          credits(info),
          licence(info),
        );
      } catch (err) {
        if (!ctx.signal.aborted) {
          host.replaceChildren(ui.banner({
            kind: "bad",
            title: "Сведения не загрузились",
            text: err && err.message ? err.message : String(err),
            actions: ui.button({ label: "Повторить", icon: "refresh", size: "s", onClick: start }),
          }));
        }
      }
    }

    start();
    return () => {};
  },
};
