// VICTORA Engine Launcher — page "Оборудование" (owner: MONITOR).
// What this PC can do, read through the system's own interfaces by backend/gpu_probe.py (DXGI and Direct3D 12
// CheckFeatureSupport, NVML, IOCTL_STORAGE_QUERY_PROPERTY, EnumDisplaySettings, GetSystemPowerStatus): the card, its
// driver and features, the processor, memory, drives and screens; the runtime's requirements; and "Подобрать
// профиль" (Auto Detect & Optimize), which says why it picks a profile and applies it only when asked.
// Backend: GET /api/hardware/capabilities, POST /api/hardware/capabilities/refresh and /api/hardware/optimize.

const KIND_TEXT = { nvme: "NVMe", ssd: "SSD", hdd: "HDD (жёсткий диск)", unknown: "не определён" };
const ARCH_TEXT = { turing: "Turing (RTX 20)", ampere: "Ampere (RTX 30)", ada: "Ada Lovelace (RTX 40)",
  blackwell: "Blackwell (RTX 50)" };
const VENDOR_TEXT = { nvidia: "NVIDIA", amd: "AMD", intel: "Intel", other: "другой" };

export default {
  id: "system",
  title: "Оборудование",
  icon: "cpu",
  order: 16,

  async mount(el, ctx) {
    const { ui, fmt, api } = ctx;
    const { h } = ui;
    let answer = null;

    const refreshBtn = ui.button({ label: "Проверить снова", icon: "refresh", onClick: refresh });
    const applyBtn = ui.button({ label: "Подобрать и применить", icon: "sparkles", kind: "primary", onClick: apply });
    el.append(ui.pageHeader({
      title: "Оборудование",
      subtitle: "Что умеют видеокарта, процессор, память и диски этого ПК — по ответам самой системы, а не по "
        + "названию модели, — и какой профиль графики им подходит.",
      actions: ui.row(refreshBtn, applyBtn),
    }));
    const body = h("div", { class: "stack" }, ui.skeleton({ height: "12rem" }));
    el.append(body);

    async function load() {
      try {
        answer = await api.get("/api/hardware/capabilities", null, { signal: ctx.signal });
      } catch (err) {
        if (!err.aborted) {
          body.replaceChildren(ui.banner({ kind: "bad", title: "Сведения не получены", text: err.message }));
        }
        return;
      }
      render();
    }

    async function refresh() {
      const started = await api.post("/api/hardware/capabilities/refresh", {});
      const job = await ctx.trackJob(started.job, () => {});
      if (job.state === "done" && job.result && !job.result.ok) {
        ctx.toast(job.result.error || "Опрос не удался.", "bad");
      }
      await load();
    }

    async function apply() {
      const explained = answer && answer.explain;
      if (!explained) {
        ctx.toast("Сведения об этом ПК ещё не собраны.", "warn");
        return;
      }
      const yes = await ctx.confirm({
        title: `Применить профиль «${explained.name}»?`,
        text: `${explained.reason}\n\nПрофиль можно сменить в любой момент на странице «Графика»; диагностические `
          + "настройки останутся как есть.",
        confirmLabel: "Применить",
      });
      if (!yes) {
        return;
      }
      const result = await api.post("/api/hardware/optimize", { apply: true });
      if (result.applied) {
        ctx.toast(`Профиль «${result.profile_name || explained.name}» выбран.`, "ok");
      }
      await load();
    }

    const yesNo = (value, yes = "есть", no = "нет") => (value === true ? yes : value === false ? no : "—");
    const okChip = (ok) => (ok === true ? ui.chip({ label: "да", tone: "ok", icon: "check" })
      : ok === false ? ui.chip({ label: "нет", tone: "bad", icon: "x" }) : ui.chip({ label: "не известно" }));

    function explainCard(explained) {
      if (!explained) {
        return ui.card({ title: "Подбор профиля", icon: "sparkles" },
          ui.emptyState({ compact: true, icon: "clock",
            title: answer.reading ? "Сведения ещё собираются" : "Подбор недоступен",
            text: answer.reading ? "Опрос системы занимает несколько секунд после запуска лаунчера."
              : "Возможности видеокарты не прочитаны, а по одному названию карты профиль не подбирается. "
                + "Нажмите «Проверить снова» или выберите профиль на странице «Графика»." }));
      }
      const parts = [];
      if (explained.blockers.length) {
        parts.push(ui.banner({ kind: "bad", title: "Рантайм на этом ПК не запустится",
          text: h("ul", { class: "sy-list" }, explained.blockers.map((t) => h("li", {}, t))) }));
      }
      parts.push(h("p", { class: "sy-reason" }, explained.reason));
      parts.push(ui.table({
        dense: true,
        columns: [
          { key: "label", label: "Что учтено" },
          { key: "value", label: "Значение", render: (r) => r.value || "—" },
          { key: "effect", label: "Как влияет", render: (r) => h("span", { class: r.tone ? `sy-tone-${r.tone}` : "" },
            r.effect || "") },
        ],
        rows: explained.factors,
      }));
      if (explained.warnings.length) {
        parts.push(ui.banner({ kind: "warn", title: "Обратите внимание",
          text: h("ul", { class: "sy-list" }, explained.warnings.map((t) => h("li", {}, t))) }));
      }
      if (explained.suggest && explained.suggest.fps_cap) {
        parts.push(h("p", { class: "muted" }, `Предел кадров ${explained.suggest.fps_cap} к/с будет выставлен, если `
          + "профиль его предлагает."));
      }
      const current = ctx.state() && ctx.state().config;
      return ui.card({
        title: "Подбор профиля", icon: "sparkles",
        subtitle: explained.measured ? "Для этой карты есть замеры на ПК владельца (RTX 3060 12 ГБ)."
          : "Для этой карты замеров нет: выбор сделан по её возможностям, а не по числам кадров.",
        actions: ui.row(ui.chip({ label: `${explained.name}`, tone: "accent" }),
          ui.button({ label: "Выбрать вручную", size: "s", kind: "ghost", onClick: () => ctx.go("graphics") })),
      }, ...parts, current && current.profile_name
        ? h("p", { class: "muted" }, `Сейчас выбран: ${current.profile_name}.`) : null);
    }

    function gpuCard(gpu, caps) {
      if (!gpu) {
        return ui.card({ title: "Видеокарта", icon: "gpu" }, ui.banner({ kind: "warn",
          text: (caps.errors && (caps.errors.dxgi || caps.errors.d3d12)) || "Видеокарта с Direct3D 12 не найдена." }));
      }
      const rows = [
        ["Модель", gpu.name, VENDOR_TEXT[gpu.vendor] || null],
        ["Видеопамять", Number.isFinite(gpu.vram_gb) ? `${fmt.num(gpu.vram_gb, 1)} ГБ` : null],
        ["Драйвер", gpu.driver, gpu.driver_umd && gpu.driver_umd !== gpu.driver ? gpu.driver_umd : null],
        ["Уровень Direct3D", gpu.feature_level],
        ["Шейдерная модель", gpu.shader_model],
        ["Mesh-шейдеры", gpu.mesh_shaders ? `уровень ${gpu.mesh_shaders}` : "нет"],
        ["Трассировка лучей (DXR)", gpu.raytracing_tier ? `уровень ${gpu.raytracing_tier}` : "нет",
          "рантайм её не использует: игра обходит свой BVH сама"],
        ["Архитектура", ARCH_TEXT[gpu.architecture] || gpu.architecture],
        ["DLSS (масштабирование)", yesNo(gpu.dlss, "поддерживает карта", "нет"),
          gpu.dlss ? "нужна сборка с DLSS: проверяется на странице «Установка»" : null],
        ["Генерация кадров DLSS", yesNo(gpu.dlss_frame_generation, "поддерживает карта", "нет"),
          gpu.dlss_frame_generation ? null : "только RTX 40 и RTX 50"],
        ["Шина памяти", gpu.memory_bus_bits ? `${gpu.memory_bus_bits} бит` : null],
        ["Пропускная способность", gpu.bandwidth_gbs ? `${fmt.int(gpu.bandwidth_gbs)} ГБ/с` : null,
          gpu.bandwidth_gbs ? "по ширине шины и наибольшей частоте памяти из NVML" : null],
        ["Подключение", gpu.pcie],
        ["Ноутбук", yesNo(gpu.laptop, "да", "нет"), gpu.laptop_why],
      ];
      return ui.card({ title: "Видеокарта", icon: "gpu" }, ui.kv(rows),
        gpu.d3d12_error ? ui.banner({ kind: "warn", text: `Direct3D 12: ${gpu.d3d12_error}` }) : null);
    }

    function requirementsCard(caps) {
      return ui.card({ title: "Требования рантайма", icon: "shield",
        subtitle: "d3d12\\README.md: Windows 10/11 x64, AVX2, Direct3D 12 с шейдерной моделью 6.6 и mesh-шейдерами." },
      ui.table({
        dense: true,
        columns: [
          { key: "label", label: "Требование" },
          { key: "value", label: "У этого ПК", render: (r) => r.value || "—" },
          { key: "ok", label: "Выполнено", render: (r) => okChip(r.ok) },
          { key: "note", label: "", render: (r) => (r.note ? h("span", { class: "muted" }, r.note) : "") },
        ],
        rows: caps.requirements || [],
      }));
    }

    function cpuCard(caps, workers) {
      const cpu = caps.cpu || {};
      const ram = caps.ram || {};
      const gbText = (v, d = 1) => (Number.isFinite(v) ? `${fmt.num(v, d)} ГБ` : null);
      return ui.card({ title: "Процессор и память", icon: "memory" }, ui.kv([
        ["Процессор", cpu.name],
        ["Ядра и потоки", Number.isFinite(cpu.cores) ? `${cpu.cores} ядер, ${cpu.threads} потоков` : null],
        ["AVX2", yesNo(cpu.avx2)],
        ["AVX-512", yesNo(cpu.avx512f)],
        ["ОЗУ", gbText(ram.total_gb, 0), Number.isFinite(ram.free_gb) ? `свободно ${fmt.num(ram.free_gb, 1)} ГБ` : null],
        ["Выделяемая память (commit)", gbText(ram.commit_limit_gb, 0),
          Number.isFinite(ram.commit_free_gb) ? `свободно ${fmt.num(ram.commit_free_gb, 1)} ГБ` : null],
        ["Процессов сборки шейдеров", workers ? String(workers.count) : null, workers ? workers.rule : null],
      ]));
    }

    function drivesCard(caps) {
      return ui.card({ title: "Диски", icon: "hard-drive" }, ui.table({
        dense: true, empty: "Дисков не нашлось.",
        columns: [
          { key: "drive", label: "Диск" },
          { key: "kind", label: "Тип", render: (r) => KIND_TEXT[r.kind] || "—" },
          { key: "model", label: "Модель", render: (r) => r.model || "—" },
          { key: "free_gb", label: "Свободно", align: "right",
            render: (r) => (Number.isFinite(r.free_gb) ? `${fmt.num(r.free_gb, 1)} из ${fmt.num(r.total_gb, 0)} ГБ` : "—") },
        ],
        rows: caps.drives || [],
      }));
    }

    function displaysCard(caps) {
      return ui.card({ title: "Экраны", icon: "monitor" }, ui.table({
        dense: true, empty: "Экранов не нашлось.",
        columns: [
          { key: "monitor", label: "Экран", render: (r) => r.monitor || r.device },
          { key: "mode", label: "Режим", render: (r) => `${r.width}×${r.height}, ${r.refresh_hz} Гц` },
          { key: "adapter", label: "Видеокарта", render: (r) => r.adapter || "—" },
          { key: "primary", label: "", render: (r) => (r.primary ? ui.chip({ label: "основной", tone: "accent" }) : "") },
        ],
        rows: caps.displays || [],
      }));
    }

    function render() {
      const caps = answer.capabilities;
      refreshBtn.setDisabled(Boolean(answer.reading));
      applyBtn.setDisabled(!answer.explain || answer.explain.blockers.length > 0);
      const parts = [explainCard(answer.explain)];
      if (!caps) {
        parts.push(ui.banner({ kind: answer.reading ? "info" : "warn",
          title: answer.reading ? "Идёт опрос системы…" : "Возможности ПК не прочитаны", text: answer.error }));
        body.replaceChildren(...parts);
        return;
      }
      parts.push(requirementsCard(caps));
      parts.push(h("div", { class: "grid sy-two" }, gpuCard(caps.gpu, caps), cpuCard(caps, answer.workers)));
      const others = (caps.gpus || []).filter((g) => !caps.gpu || g.name !== caps.gpu.name);
      if (others.length) {
        parts.push(ui.card({ title: "Другие видеокарты", icon: "gpu" }, ui.kv(others.map((g) => [g.name,
          Number.isFinite(g.vram_gb) ? `${fmt.num(g.vram_gb, 1)} ГБ` : null, g.laptop ? "встроенная или вторая" : null]))));
      }
      parts.push(h("div", { class: "grid sy-two" }, drivesCard(caps), displaysCard(caps)));
      const errors = Object.entries(caps.errors || {});
      if (errors.length) {
        parts.push(ui.card({ title: "Что не удалось прочитать", icon: "alert" },
          ui.kv(errors.map(([key, text]) => [key, String(text)]))));
      }
      parts.push(h("p", { class: "muted" }, `Прочитано: ${fmt.date(caps.read_at)}.`));
      body.replaceChildren(...parts);
    }

    ctx.on("changed", (data) => {
      if (!data || !data.module || data.module === "hardware" || data.module === "config") {
        load();
      }
    });
    await load();
    return () => {};
  },
};
