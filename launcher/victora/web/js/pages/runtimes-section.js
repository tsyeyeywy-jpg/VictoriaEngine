// VICTORA Engine Launcher — the "Runtime" section of the Settings page (backend/runtimes.py).
// Every runtime the launcher knows, with its kind, version and build, and its status: Supported (every launcher
// setting reaches it), Partially supported (it starts the game; what does not apply is listed), Unsupported (it cannot
// start the game; why and what to do are listed). Runtimes are added by the Windows dialog (a folder or an
// executable) or found by a scan the user starts; one is active and can be switched at any time.
// GET /api/runtimes/list; POST add, scan, activate, recheck, forget, open-folder.

import { t } from "../i18n.js";

const TONES = { supported: "ok", partial: "warn", unsupported: "bad" };
const SOURCES = {
  manual: t("added by you"), scan: t("found by a scan"), bundled: t("beside the launcher"),
  checkout: t("the launcher's own checkout"), argument: t("given at start"),
};

export function runtimeSection(ctx) {
  const { ui, fmt, api } = ctx;
  const { h } = ui;
  const body = h("div", { class: "runtimes stack" }, ui.skeleton({ lines: 3 }));
  let shown = "";
  let busy = false;

  async function call(path, payload, okText) {
    if (busy) {
      return null;
    }
    busy = true;
    try {
      const answer = await api.post(path, payload || {});
      if (answer && answer.preview) {
        ctx.toast(t("Preview mode: nothing is changed."), "info");
        return null;
      }
      if (answer && answer.runtimes) {
        show(answer);
      }
      if (okText && !(answer && answer.cancelled)) {
        ctx.toast(okText, "ok");
      }
      return answer;
    } catch (err) {
      ctx.toast(err && err.message ? err.message : String(err), "bad");
      return null;
    } finally {
      busy = false;
    }
  }

  async function load() {
    try {
      show(await api.get("/api/runtimes/list"));
    } catch (err) {
      body.replaceChildren(ui.banner({ kind: "bad", title: t("The runtime list did not load"),
        text: err && err.message ? err.message : String(err) }));
    }
  }

  function item(runtime) {
    const tone = TONES[runtime.status] || "info";
    const facts = [
      [t("Kind"), runtime.kind],
      [t("Version"), runtime.version || t("not stated by the runtime")],
      [t("Build"), [runtime.build, runtime.builds && runtime.builds.length > 1 ? `(${runtime.builds.join(", ")})` : ""]
        .filter(Boolean).join(" ") || fmt.DASH],
      runtime.commit ? [t("Commit"), h("span", { class: "mono" }, runtime.commit)] : null,
      runtime.sha256 ? [t("SHA-256"), h("span", { class: "mono selectable", title: runtime.sha256 }, runtime.sha256.slice(0, 16) + "…")] : null,
      runtime.settings_file ? [t("Settings from"), h("span", { class: "mono" }, runtime.settings_file)] : null,
      [t("Path"), h("span", { class: "mono selectable", title: runtime.path }, fmt.path(runtime.path, 72))],
      [t("Where from"), SOURCES[runtime.source] || runtime.source || fmt.DASH],
    ].filter(Boolean);
    const notes = [];
    for (const problem of runtime.problems || []) {
      notes.push(h("li", { class: "runtime__problem" }, h("strong", {}, problem.text),
        problem.fix ? h("span", { class: "muted" }, " " + problem.fix) : null));
    }
    for (const limit of runtime.limits || []) {
      notes.push(h("li", { class: "runtime__limit muted" }, limit));
    }
    const actions = [];
    if (!runtime.active && runtime.status !== "unsupported") {
      actions.push(ui.button({ label: t("Use this runtime"), icon: "check", size: "s", kind: "primary",
        onClick: () => call("/api/runtimes/activate", { id: runtime.id }, t("The runtime is switched: the next start uses it.")) }));
    }
    actions.push(ui.button({ label: t("Check again"), icon: "refresh", size: "s",
      onClick: () => call("/api/runtimes/recheck", { id: runtime.id }) }));
    actions.push(ui.button({ label: t("Open folder"), icon: "folder", size: "s",
      onClick: () => call("/api/runtimes/open-folder", { id: runtime.id }) }));
    actions.push(ui.button({ label: t("Forget"), icon: "trash", size: "s", kind: "ghost",
      onClick: async () => {
        const sure = await ui.confirm({ title: t("Forget this runtime?"), text: t("The launcher stops listing it. Its files are not touched; it can be added again."),
          items: [runtime.path], confirmLabel: t("Forget") });
        if (sure) {
          call("/api/runtimes/forget", { id: runtime.id });
        }
      } }));
    return ui.card({
      class: ["runtime", runtime.active && "runtime--active"].filter(Boolean).join(" "),
      icon: runtime.family === "victory" ? "layers" : "package",
      title: runtime.label || runtime.kind,
      subtitle: runtime.active ? t("Active: the next start uses it") : null,
      actions: h("div", { class: "row" }, ui.badge(runtime.status_text, tone)),
    },
    ui.kv(facts),
    notes.length ? h("ul", { class: "runtime__notes" }, notes) : null,
    h("div", { class: "row runtime__actions" }, actions));
  }

  function show(data) {
    const text = JSON.stringify(data);
    if (text === shown) {
      return;
    }
    shown = text;
    const list = data.runtimes || [];
    const children = [];
    if (!list.some((r) => r.active)) {
      children.push(ui.banner({
        kind: "warn", title: t("No runtime is selected"),
        text: t("The launcher has no runtime of its own. Add the folder of a Leonida package or checkout, a VIctory checkout, or a runtime executable (for example a VIctory release build), or scan the drives for one."),
      }));
    }
    for (const runtime of list) {
      children.push(item(runtime));
    }
    if (!list.length) {
      children.push(ui.emptyState({ icon: "package", title: t("No runtimes yet"),
        text: t("Nothing is looked for without you: add a runtime or start a scan."), compact: true }));
    }
    body.replaceChildren(...children);
  }

  const actions = h("div", { class: "row" },
    ui.button({ label: t("Add folder…"), icon: "folder", size: "s",
      onClick: () => call("/api/runtimes/add", { kind: "folder" }) }),
    ui.button({ label: t("Add executable…"), icon: "plus", size: "s",
      onClick: () => call("/api/runtimes/add", { kind: "file" }) }),
    ui.button({ label: t("Scan drives"), icon: "search", size: "s",
      onClick: () => call("/api/runtimes/scan", { where: "drives" }, t("Looking for runtimes: the list updates when the scan ends.")) }),
    ui.button({ label: t("Scan a folder…"), icon: "search", size: "s",
      onClick: () => call("/api/runtimes/scan", { where: "folder" }) }),
    ui.button({ label: t("Check all"), icon: "refresh", size: "s", kind: "ghost",
      onClick: () => call("/api/runtimes/recheck", {}) }));

  ctx.on("changed", (data) => {
    if (!data || !data.module || data.module === "runtimes") {
      load();
    }
  });

  load();
  return ui.section({
    title: t("Runtime"),
    description: t("What starts the game. A file name decides nothing: each runtime is checked by its contents (64-bit program, command line, settings, DLLs). Nothing is run while it is checked."),
    actions,
  }, body);
}
