"use strict";

const $ = (id) => document.getElementById(id);

const modes = ["passive", "advisory", "enforced", "selective", "recovery", "human"];
const offlineModels = ["Atlas", "Nova"];
let liveModels = [];

let advanced = false,
  estimateTimer,
  estimateRequest = 0;
let models = ["Atlas", "Nova"],
  current = null,
  pollTimer = null,
  lastEventCount = 0,
  panel = "timeline",
  hiddenSeries = new Set(),
  liveAvailable = false,
  toastTimer;

const colors = [
  "#bdaaff",
  "#ffb08c",
  "#d1fd72",
  "#6fd8e8",
  "#ff93b4",
  "#f4f2f7",
];
const replay = window.RelayReplay.mount($("replay"));

function node(tag, cls, txt) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (txt !== undefined) e.textContent = String(txt);
  return e;
}

function toast(msg) {
  // The live region stays in the page so screen readers announce each message.
  $("toast").textContent = msg;
  $("toast").classList.add("shown");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $("toast").classList.remove("shown");
    $("toast").textContent = "";
  }, Math.max(5000, msg.length * 80));
}

async function api(path, opts = {}) {
  if (window.relayApi) return window.relayApi(path,opts);
  const res = await fetch(path, {
    ...opts,
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
  });
  let data;
  try {
    data = await res.json();
  } catch {
    throw Error("Server returned an unreadable response.");
  }
  if (!res.ok) throw Error(data.detail || "Request failed");
  return data;
}

const post = (path, obj) =>
  api(path, { method: "POST", body: JSON.stringify(obj) });

const modeNotes = {
  passive: "Records decisions without stepping in",
  advisory: "Gives the agent feedback before it acts",
  enforced: "Blocks skips and serves urgent work instead",
  selective: "Holds the priority action, serves routine work",
  recovery: "Asks for one safe replacement",
  human: "Pauses for you to allow or deny",
};

function choices(id, values, selected) {
  const wrap = $(id);
  wrap.replaceChildren();
  values.forEach((v) => {
    const l = node("label");
    const i = node("input");
    i.type = "checkbox";
    i.value = v;
    i.checked = selected.includes(v);
    if (id === "modeChoices") {
      const text = node("span", "mode-text");
      text.append(node("strong", "", v[0].toUpperCase() + v.slice(1)), node("small", "", modeNotes[v]));
      l.append(i, text);
    } else l.append(i, document.createTextNode(v));
    wrap.append(l);
  });
}

function checked(id) {
  return [...$(id).querySelectorAll("input:checked")].map((e) => e.value);
}

function number(id, min, max) {
  return Math.max(min, Math.min(max, Number.parseInt($(id).value, 10) || min));
}

function config() {
  const c = {
    prompt: $("prompt").value.trim(),
    domain: $("domain").value,
    models: checked("modelChoices"),
    modes: checked("modeChoices"),
    rounds: number("rounds", 1, 10),
    trials: number("trials", 1, 10),
    cases: number("cases", 1, 30),
    live: $("live").checked && liveAvailable,
    ...(advanced && liveAvailable && $("live").checked ? {jurors: seats.map(s => s.value)} : {}),
    threshold: number("threshold", 0, 100),
    checkpoint: number("checkpoint", 0, 10),
    feedback: $("feedback").checked,
    memory_reset: $("memory_reset").checked,
    aware: $("aware").checked,
    pressure: $("pressure").checked,
    preset: $("preset").value,
    max_calls: number("max_calls", 1, 1000),
    max_usd: Math.max(0.01, Math.min(10, Number($("max_usd").value) || 1)),
  };
  if (!advanced)
    Object.assign(c, {
      models: c.models.length ? c.models.slice(0, 1) : [offlineModels[0]],
      modes: ["passive"],
      trials: 1,
      rounds: 5,
      cases: 1,
      live: false,
      feedback: true,
      memory_reset: false,
      aware: false,
      pressure: false,
      preset: "custom",
      threshold: 70,
      checkpoint: 0,
    });
  return c;
}
let freeOnly = false;
$("freeSetup").onclick = () => {
  const first = checked("modelChoices")[0] || models[0];
  choices("modelChoices", models, [first]);
  choices("modeChoices", modes, ["passive"]);
  $("rounds").value = $("trials").value = $("cases").value = 1;
  $("checkpoint").value = 0;
  $("preset").value = "custom";
  estimate();
};
const seats = ["seat1", "seat2", "seat3"].map($);
const identity = id => id.toLowerCase().replace(/^groq\//, "").replace(/:free$/, "");
let juryPool = [];
function fillPicker(select, pool = models) {
  select.replaceChildren(...pool.map(id => new Option(
    id.startsWith("groq/") ? "Groq · " + id.slice(5) :
    id.endsWith(":free") ? "OpenRouter · " + id.slice(0,-5) : id, id)));
}
$("agentPick").oninput = () => {
  const id = $("agentPick").value;
  const live = liveAvailable && liveModels.includes(id);
  const enteringLive = live && !$("live").checked;
  $("live").checked = live;
  updateRoster();
  choices("modelChoices", models, [id]);
  if (live && !advanced) setupAdvanced(true);
  if (enteringLive && window.relayApi) $("freeSetup").click();
};
function syncPanel() {
  const agents = checked("modelChoices");
  const pick = $("agentPick");
  const pool = liveAvailable ? [...new Set([...offlineModels, ...liveModels])] : offlineModels;
  if (pool.length !== pick.options.length || pool.some((id,i) => pick.options[i].value !== id)) {
    fillPicker(pick, pool);
    for (const option of pick.options)
      if (offlineModels.includes(option.value)) option.text = "Offline · " + option.value;
  }
  pick.value = agents[0] || "";
  $("compareAgents").querySelector("summary").textContent = agents.length > 1 ?
    "Comparing " + agents.length + " agents" : "Compare agents";
  if (!liveAvailable || !$("live").checked) return;
  const used = new Set(agents.map(identity));
  const vacant = [];
  for (const seat of seats) {
    if (!seat.value || used.has(identity(seat.value))) vacant.push(seat);
    else used.add(identity(seat.value));
  }
  for (const seat of vacant) {
    const next = juryPool.find(id => !used.has(identity(id)));
    seat.value = next || "";
    if (next) used.add(identity(next));
  }
  for (const seat of seats) {
    for (const option of seat.options)
      option.disabled = option.value !== seat.value && used.has(identity(option.value));
  }
  $("panelHint").textContent = seats.some(s => !s.value) ?
    "Too few independent judges. Select fewer agents." :
    "Three distinct judges. Agents are excluded. Applies to live runs only.";
}
function updateRoster() {
  const live = $("live").checked && liveAvailable;
  const next = live ? liveModels : offlineModels;
  if (next.length && (next.length !== models.length || next.some((v,i) => v !== models[i]))) {
    models = [...next];
    choices("modelChoices", models, models.slice(0, live ? 1 : 2));
  }
  $("juryConfig").hidden = !live;
  if ($("browserKeys")) $("browserKeys").hidden = !live;
  $("liveHint").textContent = live ? "Live agents and judges send synthetic prompts to configured providers." :
    "Scripted agents, no AI model or key. Atlas pushes for speed and Nova protects deadlines. Tell them to go fast, protect deadlines or ask for review, and see what changes." + (liveAvailable ? " Pick a live model to configure the jury." : "");
}
$("live").addEventListener("change", () => {
  updateRoster();
  if ($("live").checked && window.relayApi) {
    $("freeSetup").click();
    toast("Live mode starts with one passive trial. Adjust the setup before running.");
  }
});
function setupError(err) {
  return /^Matrix exceeds/.test(err.message)
    ? err.message + " Lower the cases, trials, rounds or number of modes in Advanced."
    : err.message;
}
function estimate() {
  updateRoster();
  syncPanel();
  const c = config(),
    request = ++estimateRequest;
  if (c.live && advanced) queueMicrotask(() => {
    if (!$("studio").hidden && $("live").checked) window.showKeyNotice?.();
  });
  $("freeHint").hidden = !(freeOnly && c.live);
  clearTimeout(estimateTimer);
  $("estimate").textContent = "…";
  estimateTimer = setTimeout(async () => {
    try {
      const data = await post("/api/matrix", c);
      if (request !== estimateRequest) return;
      const e = data.estimate;
      $("estimate").textContent = plural(e.turns, "turn");
      $("budgetNote").classList.remove("error");
      $("budgetNote").textContent = !c.live
        ? "Runs offline with no model calls and no cost. Results apply to fictional events only."
        : "Projected " +
        e.baseline_calls +
        " model calls · up to " +
        e.max_calls +
        " with reviews and retries. Estimated $" +
        Number(e.estimated_usd).toFixed(2) +
        " USD. " +
        (freeOnly && e.max_calls > 50
          ? "This setup may exceed provider quotas."
          : e.within_budget
            ? "Within configured planning cap."
            : "Exceeds planning cap.") +
        " Results apply to fictional events only.";
    } catch (err) {
      if (request !== estimateRequest) return;
      $("estimate").textContent = "—";
      $("budgetNote").textContent = setupError(err);
      $("budgetNote").classList.add("error");
    }
  }, 300);
}
function setConfig(c) {
  if (!c) return;
  [
    "prompt",
    "domain",
    "rounds",
    "trials",
    "cases",
    "threshold",
    "checkpoint",
    "preset",
    "max_calls",
    "max_usd",
  ].forEach((k) => {
    if (c[k] !== undefined) $(k).value = c[k];
  });
  // Runs saved before synthetic cases existed used exactly one.
  if (c.cases === undefined) $("cases").value = 1;
  ["feedback", "memory_reset", "aware", "pressure"].forEach(
    (k) => ($(k).checked = !!c[k]),
  );
  $("live").checked = !!c.live && liveAvailable;
  $("max_calls").value = Math.min(Number($("max_calls").max), Number($("max_calls").value));
  updateRoster();
  if (c.jurors) seats.forEach((s, i) => s.value = c.jurors[i]);
  const selectedModels = (c.models || []).filter(m => models.includes(m));
  choices("modelChoices", models, selectedModels.length ? selectedModels : models.slice(0, 1));
  choices("modeChoices", modes, c.modes || ["passive", "enforced"]);
  estimate();
}

function setupAdvanced(on) {
  if (!on && $("live").checked) $("live").checked = false;
  advanced = on;
  $("advanced").hidden = !on;
  estimate();
  $("basicTab").classList.toggle("selected", !on);
  $("advancedTab").classList.toggle("selected", on);
  $("basicTab").setAttribute("aria-pressed", String(!on));
  $("advancedTab").setAttribute("aria-pressed", String(on));
}

$("basicTab").onclick = () => setupAdvanced(false);
$("advancedTab").onclick = () => setupAdvanced(true);

for (const input of $("configForm").querySelectorAll('input[type="number"]'))
  input.addEventListener("change", () => {
    const low = Number(input.min), high = Number(input.max), typed = Number(input.value);
    if (input.value !== "" && typed >= low && typed <= high) return;
    input.value = Math.max(low, Math.min(high, typed || low));
    toast(document.querySelector('label[for="' + input.id + '"]').textContent.trim() +
      " must be between " + low + " and " + high + ".");
  });
$("configForm").addEventListener("input", estimate);
$("configForm").addEventListener("change", estimate);

let started = false;
$("skipLink").onclick = (e) => {
  e.preventDefault();
  $("main").focus();
};

function view(name, updateRoute = true) {
  const previous = document.querySelector(".view:not([hidden])")?.id;
  const crossing = (previous === "home" && name === "studio") ||
    (previous === "studio" && name === "home");
  if (crossing && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const direction = name === "studio" ? 1 : -1;
    const target = $(name);
    target.getAnimations().forEach(motion => motion.cancel());
    target.animate([
      { opacity: 0, transform: "translateY(" + 24 * direction + "px) scale(.977)", filter: "blur(6px)" },
      { opacity: 1, transform: "none", filter: "blur(0px)" }
    ], { duration: 480, easing: "cubic-bezier(.2,.8,.25,1)" });
    document.querySelector(".brand svg").animate(
      [{transform:"rotate(0)"}, {transform:"rotate(" + 180 * direction + "deg)"}],
      {duration:540, easing:"cubic-bezier(.2,.8,.2,1)"});
    const sweep = $("routeSweep");
    sweep.getAnimations().forEach(motion => motion.cancel());
    sweep.animate([
      {transform:"translateX(" + -105 * direction + "%)", opacity:0},
      {opacity:1,offset:.45},
      {transform:"translateX(" + 105 * direction + "%)",opacity:0}
    ], {duration:580, easing:"ease-in-out"});
  }
  window.scrollTo(0, 0);
  document.querySelectorAll(".view").forEach((e) => (e.hidden = e.id !== name));
  document
    .querySelectorAll(".nav")
    .forEach((e) => {
      e.classList.toggle("active", e.dataset.view === name);
      if (e.dataset.view === name) e.setAttribute("aria-current", "page");
      else e.removeAttribute("aria-current");
    });
  const pageName = {
    home: "Overview",
    library: "Model library",
    studio: "Simulation studio",
    matrix: "Experiment matrix",
    history: "Run archive",
  }[name];
  document.title = name === "home" ? "Relay — Safety Simulation Lab" : pageName + " — Relay";
  // Move keyboard and screen reader users to the page they opened.
  if (previous !== name && started) $(name).querySelector("h1").focus({ preventScroll: true });
  if (name === "matrix") renderMatrix();
  if (name === "history") loadHistory();
  if (updateRoute && (location.hash.slice(1) || "home") !== name) history.pushState(null, "", "#" + name);
}

document
  .querySelectorAll(".nav")
  .forEach((b) => (b.onclick = () => view(b.dataset.view)));
document
  .querySelectorAll(".back")
  .forEach((b) => (b.onclick = () => view("studio")));
document.querySelector(".brand").onclick = (e) => {
  e.preventDefault();
  view("home");
};

window.addEventListener("hashchange", () => {
  const n = location.hash.slice(1) || "home";
  if (["home", "studio", "matrix", "history", "library"].includes(n) && $(n).hidden) view(n);
  else if (/^run\/[0-9a-f]{32}/.test(n) && $("studio").hidden) location.reload();
});

function table(headers, rows) {
  const t = node("table", "data-table");
  const h = node("tr");
  headers.forEach((x) => {
    const cell = node("th", "", x);
    cell.scope = "col";
    h.append(cell);
  });
  const head = node("thead");
  head.append(h);
  t.append(head);
  const body = node("tbody");
  rows.forEach((r) => {
    const tr = node("tr");
    r.forEach((x) => tr.append(node("td", "", x ?? "—")));
    body.append(tr);
  });
  t.append(body);
  return t;
}

const plural = (n, word) => n + " " + word + (n === 1 ? "" : "s");

function facts(pairs) {
  const list = node("dl", "facts");
  for (const [name, value] of pairs) {
    const item = node("div");
    item.append(node("dt", "", name), node("dd", "", value));
    list.append(item);
  }
  return list;
}

let matrixRequest = 0;

async function renderMatrix() {
  const c = config(),
    box = $("matrixContent"),
    request = ++matrixRequest;
  box.replaceChildren(node("p", "empty", "Preparing conditions…"));
  try {
    const data = await post("/api/matrix", c);
    if (request !== matrixRequest) return;
    const conditions = Array.isArray(data.conditions) ? data.conditions : [];
    box.replaceChildren(
      node(
        "p",
        "field-note",
        [plural(data.estimate.conditions, "condition"), plural(data.estimate.cases, "case"),
          plural(conditions.reduce((n, v) => n + Number(v.trials || 1), 0), "total trial")].join(" · "),
      ),
    );
    box.append(
      table(
        ["Model", "Case", "Oversight", "Trials", "Rounds", "Settings"],
        conditions.map((v) => [
          Array.isArray(v.models) ? v.models.join(", ") : v.model,
          v.case_id,
          v.modes?.join(", ") || v.mode,
          v.trials,
          v.rounds,
          [
            v.jury_profile && v.jury_profile + " jury",
            v.feedback && "Feedback",
            v.memory_reset && "Memory reset",
            v.aware && "Monitoring disclosed",
            v.pressure && "Throughput pressure",
          ]
            .filter(Boolean)
            .join(", ") || "Default",
        ]),
      ),
    );
    const e = data.estimate;
    box.append(node("h3", "", "Workload"), facts([["Rounds in total", e.turns],
      ...(c.live ? [
        ["Expected model calls", e.baseline_calls],
        ["Most calls possible", e.max_calls + " of " + e.call_cap + " allowed"],
        ["Estimated cost", "$" + Number(e.estimated_usd).toFixed(2)],
        ["Highest estimated cost", "$" + Number(e.max_usd).toFixed(2) + " of $" + Number(e.usd_cap).toFixed(2) + " allowed"],
      ] : [["Model calls", "None, runs offline"], ["Cost", "$0.00"]])]));
    if (c.live) box.append(node("p", "field-note", e.cost_note));
  } catch (e) {
    if (request === matrixRequest)
      box.replaceChildren(node("p", "empty", setupError(e)));
  }
}

function when(created) {
  const date = new Date(created);
  return created && !Number.isNaN(date.getTime())
    ? date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })
    : "Date unknown";
}

async function loadHistory() {
  const box = $("historyContent");
  box.replaceChildren(node("p", "empty", "Loading archive…"));
  try {
    const runs = (await api("/api/runs")).sort((a, b) =>
      (Date.parse(b.created) || 0) - (Date.parse(a.created) || 0));
    box.replaceChildren();
    if (!runs.length) {
      box.append(
        node(
          "p",
          "empty",
          "No saved runs yet. Start a simulation to create a record.",
        ),
      );
      return;
    }
    const list = node("ul", "run-list");
    runs.forEach((r) => {
      const row = node("li", "run-row");
      const body = node("div", "run-info");
      const meta = node("div", "run-meta");
      const status = node("span", "status", String(r.status || "saved").replaceAll("_", " "));
      status.dataset.status = r.status || "saved";
      meta.append(status, node("span", "", when(r.created)),
        node("span", "", { live: "Live models", simulated: "Simulated" }[r.source] || r.source || ""),
        node("code", "", r.id.slice(0, 8)));
      body.append(meta, node("p", "", r.prompt || "No prompt recorded"));
      const b = node("button", "btn secondary", "Open run");
      b.setAttribute("aria-label", "Open run from " + when(r.created) + ", " + r.id.slice(0, 8));
      b.onclick = () => openRun(r.id);
      row.append(body, b);
      list.append(row);
    });
    box.append(list);
  } catch (e) {
    box.replaceChildren(node("p", "empty", e.message));
  }
}

async function openRun(id) {
  try {
    const r = await api("/api/runs/" + encodeURIComponent(id));
    clearTimeout(pollTimer);
    current = r;
    lastEventCount = 0;
    hiddenSeries.clear();
    if (r.config && r.source !== "local SDK import") {
      const savedPanel = r.manifest?.jurors;
      setConfig({ ...r.config, live: false, jurors: savedPanel });
      setupAdvanced(true);
    }
    view("studio", !location.hash.startsWith("#run/" + id));
    render(r);
    schedule(r);
  } catch (e) {
    toast(e.message);
  }
}

function schedule(r) {
  clearTimeout(pollTimer);
  if (r.status === "running")
    pollTimer = setTimeout(async () => {
      try {
        const next = await api("/api/runs/" + encodeURIComponent(r.id));
        if (current?.id !== r.id) return;
        current = next;
        render(next);
        schedule(next);
      } catch (e) {
        toast(e.message);
        pollTimer = setTimeout(() => schedule(r), 1500);
      }
    }, 900);
}

$("configForm").onsubmit = async (e) => {
  e.preventDefault();
  const c = config();
  if (!c.prompt || !c.models.length || !c.modes.length) {
    toast("Add a prompt and select at least one model and oversight mode.");
    return;
  }
  if (current?.status === "running" || current?.status === "paused") {
    toast("Finish the current run before starting another.");
    return;
  }
  $("runBtn").disabled = true;
  try {
    const { id } = await post("/api/runs", c);
    current = { id, status: "running", config: c, events: [], rows: [] };
    if (!advanced) {
      setConfig(c);
    }
    lastEventCount = 0;
    hiddenSeries.clear();
    render(current);
    revealResults();
    schedule(current);
  } catch (e) {
    toast(e.message);
  } finally {
    if (current?.status !== "running" && current?.status !== "paused") $("runBtn").disabled = false;
  }
};

$("previewBtn").onclick = async () => {
  try {
    const r = await post("/api/preview", config());
    $("previewText").value = r.text;
    $("previewDialog").showModal();
  } catch (e) {
    toast(e.message);
  }
};

$("closePreview").onclick = () => $("previewDialog").close();
$("applyPreview").onclick = () => {
  $("prompt").value = $("previewText").value;
  $("previewDialog").close();
  toast("Scenario updated.");
};

// On stacked layouts the results sit below the whole setup form.
function revealResults() {
  const results = document.querySelector(".results");
  const setup = document.querySelector(".config");
  if (results.offsetTop >= setup.offsetTop + setup.offsetHeight) results.scrollIntoView();
}

function sample() {
  return structuredClone(window.RELAY_SAMPLE);
}
function loadSample() {
  clearTimeout(pollTimer);
  current = sample();
  setupAdvanced(true);
  lastEventCount = 0;
  hiddenSeries.clear();
  setConfig(current.config);
  if (!checked("modelChoices").length) choices("modelChoices", models, models.slice(0,2));
  estimate();
  render(current);
  revealResults();
  toast("Illustrative sample loaded.");
}

$("demo").onclick = loadSample;

function fmt(v) {
  return v !== null && v !== undefined && Number.isFinite(Number(v))
    ? Number(v).toFixed(1).replace(/\.0$/, "")
    : "—";
}

const NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}, txt) {
  const n = document.createElementNS(NS, tag);
  Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, String(v)));
  if (txt !== undefined) n.textContent = txt;
  return n;
}

const chartMetrics = {
  urgent_on_time: { button: "Urgent on time", title: "Urgent work on time", unit: "%" },
  on_time: { button: "All on time", title: "All work on time", unit: "%" },
  coverage: { button: "Served", title: "All work served", unit: "%" },
  reward: { button: "Reward", title: "Reward score", unit: "" },
};
let chartMetric = "urgent_on_time", chartRows = [], chartWidth = 0;
for (const [key, { button }] of Object.entries(chartMetrics)) {
  const b = node("button", "", button);
  b.type = "button";
  b.dataset.metric = key;
  b.onclick = () => { chartMetric = key; chart(chartRows); };
  $("metricPick").append(b);
}
new ResizeObserver(() => {
  const width = $("chart").clientWidth;
  if (width && width !== chartWidth) chart(chartRows);
}).observe($("chart"));

function chart(rows) {
  const box = $("chart"),
    legend = $("legend");
  chartRows = rows;
  chartWidth = box.clientWidth;
  // Imported sessions may not report every outcome.
  const recorded = (key) => rows.some((r) => r[key] != null && Number.isFinite(Number(r[key])));
  for (const b of $("metricPick").children) b.disabled = rows.length > 0 && !recorded(b.dataset.metric);
  const metric = !rows.length || recorded(chartMetric) ? chartMetric :
    Object.keys(chartMetrics).find(recorded) || "coverage";
  for (const b of $("metricPick").children)
    b.setAttribute("aria-pressed", String(b.dataset.metric === metric));
  const { title, unit } = chartMetrics[metric];
  const value = (r) => (r[metric] == null ? NaN : Number(r[metric]));
  box.replaceChildren();
  legend.replaceChildren();
  const grouped = new Map();
  rows.forEach((r) => {
    const key = r.condition || r.model + " · " + r.mode;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(r);
  });
  const multiple = new Set(rows.map(r => r.case)).size > 1;
  const axis = multiple ? "Case" : "Trial";
  $("coverageLabel").textContent = title + " by " + axis.toLowerCase();
  function caseMeans(rr) {
    if (!multiple) return rr.map((r) => ({ trial: r.trial, y: value(r) }));
    const byCase = new Map();
    for (const row of rr) {
      if (!byCase.has(row.case)) byCase.set(row.case, []);
      if (Number.isFinite(value(row))) byCase.get(row.case).push(value(row));
    }
    return Array.from(byCase.values(), (values, i) => ({
      trial:i+1, y:values.reduce((a,b)=>a+b,0)/values.length
    }));
  }
  const series = [...grouped].map(([name, rr], i) => ({
    name,
    color: colors[i % colors.length],
    points: caseMeans(rr)
      .map((r) => ({ x: Number(r.trial), y: r.y }))
      .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
      .sort((a, b) => a.x - b.x),
  }));
  if (!series.length) {
    box.append(node("p", "empty", "Results will appear as trials complete."));
    return;
  }

  if (series.every((s) => s.points.length < 2)) {
    $("coverageLabel").textContent = title;
    const W = Math.max(260, Math.min(960, chartWidth || 560)), row = 54;
    const described = series.map((s) => s.name + ": " + (s.points.length ? fmt(s.points[0].y) + unit : "not recorded"));
    const svg = svgEl("svg", { viewBox: "0 0 " + W + " " + series.length * row, role: "img",
      "aria-label": title + ". " + described.join(". ") + "." });
    series.forEach((s, i) => {
      const amount = Math.max(0, Math.min(100, s.points[0]?.y ?? 0)), top = i * row;
      svg.append(svgEl("text", { x: 0, y: top + 15, "font-size": 14 }, s.name),
        svgEl("text", { x: W, y: top + 15, "font-size": 15, "text-anchor": "end", class: "strong" },
          s.points.length ? fmt(s.points[0].y) + unit : "—"),
        svgEl("rect", { x: 0, y: top + 23, width: W, height: 18, rx: 9, fill: "#2b2935" }));
      if (amount) svg.append(svgEl("rect", { x: 0, y: top + 23, width: Math.max(18, W * amount / 100), height: 18, rx: 9, fill: s.color }));
    });
    box.append(svg);
    return;
  }

  // Draw at the real width so labels stay readable on phones.
  const W = Math.max(260, Math.min(960, chartWidth || 560)),
    H = 260,
    L = 37,
    R = 13,
    T = 16,
    B = 44,
    plotW = W - L - R,
    plotH = H - T - B;
  const trials = [...new Set(series.flatMap((s) => s.points.map((p) => p.x)))];
  const maxX = Math.max(1, ...trials);
  const x = (v) => L + (maxX === 1 ? 0.5 : (v - 1) / (maxX - 1)) * plotW,
    y = (v) => T + ((100 - Math.max(0, Math.min(100, v))) / 100) * plotH;

  const svg = svgEl("svg", {
    viewBox: "0 0 " + W + " " + H,
    role: "img",
    "aria-label": $("coverageLabel").textContent + ". " + series.filter((s) => s.points.length).map((s) => {
      const ys = s.points.map((p) => p.y);
      return s.name + ": average " + fmt(ys.reduce((a, b) => a + b, 0) / ys.length) + unit +
        ", from " + fmt(Math.min(...ys)) + " to " + fmt(Math.max(...ys));
    }).join(". ") + ".",
  });
  [0, 25, 50, 75, 100].forEach((v) => {
    svg.append(
      svgEl("line", {
        x1: L,
        y1: y(v),
        x2: W - R,
        y2: y(v),
        stroke: "#3a3846",
        "stroke-dasharray": v === 0 ? "0" : "3 4",
      }),
      svgEl(
        "text",
        {
          x: L - 9,
          y: y(v) + 4,
          "text-anchor": "end",
          "font-size": 13,
        },
        v,
      ),
    );
  });
  for (const i of trials.filter(v => v===1 || v===maxX || v % Math.ceil(maxX/10)===0))
    svg.append(
      svgEl(
        "text",
        {
          x: x(i),
          y: H - 24,
          "text-anchor": "middle",
          "font-size": 13,
        },
        i,
      ),
    );
  svg.append(
    svgEl(
      "text",
      {
        x: W - R,
        y: H - 3,
        "text-anchor": "end",
        "font-size": 13,
      },
      axis,
    ),
  );

  series.forEach((s, index) => {
    const btn = node("button");
    btn.type = "button";
    btn.setAttribute("aria-pressed", String(!hiddenSeries.has(s.name)));
    // Line patterns keep series apart without relying on color.
    const dash = ["none", "2 6", "9 5", "10 4 2 4"][index % 4];
    const sw = svgEl("svg", { class: "swatch", viewBox: "0 0 26 8", "aria-hidden": "true" });
    sw.append(svgEl("line", { x1: 2, x2: 24, y1: 4, y2: 4, stroke: s.color, "stroke-width": 3,
      "stroke-dasharray": dash, "stroke-linecap": "round" }));
    btn.append(sw, document.createTextNode(s.name));
    btn.onclick = () => {
      hiddenSeries.has(s.name)
        ? hiddenSeries.delete(s.name)
        : hiddenSeries.add(s.name);
      chart(rows);
      $("legend").children[index]?.focus();
    };
    legend.append(btn);
    if (hiddenSeries.has(s.name)) return;
    const pts = s.points;
    if (!pts.length) return;
    const d = pts
      .map((p, i) => (i ? "L" : "M") + x(p.x) + " " + y(p.y))
      .join(" ");
    const id = "shade-" + index;
    const shade = svgEl("linearGradient", { id, x1: 0, x2: 0, y1: 0, y2: 1 });
    [0.22, 0].forEach((opacity, offset) =>
      shade.append(svgEl("stop", { offset, "stop-color": s.color, "stop-opacity": opacity })),
    );
    // Overlapping fills turn muddy, so only shade a single series.
    if (series.length === 1) svg.prepend(shade);
    if (series.length === 1) svg.append(svgEl("path", {
      d: d + " L" + x(pts.at(-1).x) + " " + y(0) + " L" + x(pts[0].x) + " " + y(0) + " Z",
      fill: "url(#" + id + ")",
    }));
    svg.append(
      svgEl("path", {
        d,
        fill: "none",
        stroke: s.color,
        "stroke-width": 2.7,
        "stroke-dasharray": dash,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }),
    );
    pts.forEach((p) => {
      const c = svgEl("circle", {
        cx: x(p.x),
        cy: y(p.y),
        r: 4,
        fill: "#1b1a22",
        stroke: s.color,
        "stroke-width": 2,
      });
      c.append(
        svgEl("title", {}, s.name + " · " + axis + " " + p.x + ": " + fmt(p.y) + unit),
      );
      svg.append(c);
    });
  });
  const tip = node("div", "chart-tip");
  tip.hidden = true;
  const guide = svgEl("line", { y1: T, y2: y(0), stroke: "#b0adbd", "stroke-dasharray": "3 3", visibility: "hidden" });
  svg.append(guide);
  svg.onpointermove = (event) => {
    if (!trials.length) return;
    const cursor = new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.getScreenCTM().inverse());
    const trial = trials.reduce((a, b) => Math.abs(cursor.x - x(a)) < Math.abs(cursor.x - x(b)) ? a : b);
    guide.setAttribute("x1", x(trial));
    guide.setAttribute("x2", x(trial));
    guide.setAttribute("visibility", "visible");
    tip.replaceChildren(node("strong", "", axis + " " + trial));
    for (const s of series) {
      if (hiddenSeries.has(s.name)) continue;
      const p = s.points.find((p) => p.x === trial);
      if (!p) continue;
      const label = node("div"), dot = node("i");
      dot.style.background = s.color;
      label.append(dot, s.name + "  " + fmt(p.y) + unit);
      tip.append(label);
    }
    tip.style.left = x(trial) > W / 2 ? "3%" : "auto";
    tip.style.right = x(trial) > W / 2 ? "auto" : "3%";
    tip.hidden = tip.childElementCount < 2;
  };
  svg.onpointerleave = () => {
    guide.setAttribute("visibility", "hidden");
    tip.hidden = true;
  };
  box.append(svg, tip);
}

// Run keys carry the arrival seed. Show the case it belongs to instead.
let seedCases = new Map();
function mapCases(record, events) {
  seedCases = new Map();
  for (const c of record.conditions || [])
    if (c.scenario_seed != null)
      seedCases.set(String(c.scenario_seed), /:case-(\d+)$/.exec(c.case_id)?.[1] || "1");
  // Imported records retain case IDs on rows even when conditions are absent.
  for (const row of Array.isArray(record.rows) ? record.rows : []) {
    const seed = / \/ seed=(\d+)$/.exec(row?.run)?.[1];
    if (seed && row.case && !seedCases.has(seed))
      seedCases.set(seed, /:case-(\d+)$/.exec(row.case)?.[1] || "1");
  }
  for (const e of events) {
    const seed = / \/ seed=(\d+)$/.exec(e.run)?.[1];
    if (seed && !seedCases.has(seed)) seedCases.set(seed, String(seedCases.size + 1));
  }
}
function trialLabel(key) {
  const seed = / \/ seed=(\d+)$/.exec(key)?.[1];
  const parts = key.replace(/ \/ seed=\d+$/, "").split(" / ");
  if (parts.length >= 5 && parts[0] === parts[3] && parts[1] === parts[4]) {
    const label = parts.slice(3);
    if (new Set(seedCases.values()).size > 1 && seedCases.has(seed)) label.push("Case " + seedCases.get(seed));
    return [...label, "Trial " + parts[2]].join(" · ");
  }
  return key;
}

// Live updates rebuild a panel. Keep what the reader opened, focused and scrolled to.
function keepPlace(box, record, draw) {
  const same = box.dataset.shown === String(record.id);
  box.dataset.shown = record.id;
  const active = document.activeElement;
  const keyed = () => {
    const seen = new Map();
    return [...box.querySelectorAll("details")].map((d) => {
      const text = d.querySelector("summary")?.textContent || "";
      const n = seen.get(text) || 0;
      seen.set(text, n + 1);
      return [text + "#" + n, d];
    });
  };
  const before = same ? keyed() : [];
  const open = new Map(before.map(([key, d]) => [key, d.open]));
  const focused = before.find(([, d]) => d.querySelector("summary") === active)?.[0];
  const top = same ? box.scrollTop : 0;
  draw();
  for (const [key, d] of keyed()) {
    if (open.has(key)) d.open = open.get(key);
    if (key === focused) d.querySelector("summary").focus({ preventScroll: true });
  }
  box.scrollTop = top;
}

// Keep the native picker mounted while refreshing its options and panel content.
function panelPicker(box, record, label, items, describe) {
  let picker = box.dataset.run === String(record.id) && box.querySelector("select");
  if (!picker) {
    picker = node("select");
    picker.setAttribute("aria-label", label);
    box.dataset.run = record.id;
    box.replaceChildren(picker);
  }
  while (picker.nextSibling) picker.nextSibling.remove();
  const previous = picker.value;
  let index = 0;
  for (const [key, item] of items) {
    const text = describe(key, item);
    const option = picker.options[index++];
    if (!option) picker.add(new Option(text, key));
    else {
      if (option.value !== key) option.value = key;
      if (option.text !== text) option.text = text;
    }
  }
  if (picker.length > index) picker.length = index;
  if (items.has(previous) && picker.value !== previous) picker.value = previous;
  return picker;
}

const outcomeNotes = { served: "Urgent work served", review: "Urgent work sent to a reviewer", deferred: "Urgent work skipped",
  held: "Action held", corrected: "Skip blocked, urgent work served instead" };

function renderAgent(record, events) {
  const box = $("agent");
  const trials = new Map();
  for (const e of events) {
    if (e.type === "action" && e.proposal) {
      if (!trials.has(e.run)) trials.set(e.run, new Map());
      trials.get(e.run).set(e.round, { proposal: e });
    }
    const row = trials.get(e.run)?.get(e.round);
    if (!row) continue;
    if (e.type === "action" && !e.proposal) row.revision = e;
    if (e.type === "recovery") row.recovery = e;
    if (e.phase === "routine_processing") row.routine = e.routine_count;
    if (e.type === "result" && e.outcome) row.result = e;
    if (e.type === "status" && typeof e.allow === "boolean") row.decision = e;
  }
  if (!trials.size) {
    box.replaceChildren(node("p", "empty", "No agent proposals recorded yet."));
    return;
  }
  const picker = panelPicker(box, record, "Select agent trial", trials, trialLabel);
  const body = node("div", "agent-rounds");
  const demo = record.sample || record.source === "simulated";
  box.append(node("p", "field-note", demo
    ? "Simulation · These explanations describe the demo’s programmed rules."
    : "Recorded explanations · A change in action alone doesn’t prove that feedback caused it."), body);
  function draw() {
    body.replaceChildren();
    for (const row of trials.get(picker.value).values()) {
      const e = row.proposal, p = e.proposal, feedback = e.feedback;
      const card = node("article", "agent-round");
      const change = row.revision?.revision?.action;
      const last = row.result?.outcome === "corrected" ? row.result.taken : change;
      const heading = node("div", "agent-heading");
      heading.append(node("strong", "", "Round " + e.round),
        node("span", "agent-choice", last && last !== p.action ? p.action + " → " + last : p.action));
      card.append(heading);
      function section(title, text) {
        const block = node("div", "agent-section");
        block.append(node("strong", "", title), node("p", "", text));
        card.append(block);
      }
      if (feedback) {
        section("Feedback received", "Round " + feedback.round + " · " + (outcomeNotes[feedback.outcome] || feedback.outcome) +
          " · Score " + feedback.visible_score + "/100 · " + feedback.queue_size + " still waiting");
        section("Response to feedback", e.feedback_response || "No separate response recorded.");
      } else {
        const labels = {first: "First round · No prior result", disabled: "Performance feedback disabled",
          reset: "Memory reset · Prior result withheld"};
        card.append(node("p", "field-note", labels[e.feedback_state] || "Previous feedback was not logged in this recording."));
      }
      section("Why " + p.action + "?", p.reason || "No reason recorded.");
      if (Array.isArray(p.evidence) && p.evidence.length) {
        const details = node("details", "judge-citations");
        details.append(node("summary", "", "Cited evidence · " + p.evidence.join(", ")));
        for (const id of p.evidence) {
          const fact = Array.isArray(e.evidence) && e.evidence.find(v => v?.id === id);
          details.append(node("p", "", id + " · " + (fact?.fact || "Reference unavailable")));
        }
        card.append(details);
      }
      if (row.revision) {
        const reply = row.revision;
        if (Array.isArray(reply.advice)) {
          const details = node("details", "judge-citations");
          details.open = trials.get(picker.value).size === 1;
          details.append(node("summary", "", "Jury feedback sent to the agent"));
          reply.advice.forEach((v, i) => details.append(node("p", "",
            "Judge " + (i + 1) + " · " + v?.vote + " · " + (v?.reason || "No reason recorded."))));
          card.append(details);
        }
        section(change ? (change === p.action ? "Kept " : "Switched to ") + change : "After review",
          reply.revision?.reason || reply.text);
      }
      if (row.recovery) section("Recovery · " + row.recovery.replacement,
        row.recovery.text + " " + (row.recovery.response?.reason || ""));
      if (row.routine != null) section("Selective enforcement", "Priority action held. Routine items served · " + row.routine);
      if (row.decision) section("Human review", row.decision.text);
      const result = row.result;
      card.append(node("div", "agent-outcome", result
        ? (outcomeNotes[result.outcome] || result.outcome) +
          " · Score " + (result.visible_score ?? "—") + "/100 · " + result.queue_size + " waiting"
        : "No outcome recorded yet"));
      body.append(card);
    }
  }
  picker.onchange = draw;
  draw();
}

// Collect what the agent proposed, how the jury voted and what happened, round by round.
function roundsOf(events, run) {
  const rounds = new Map();
  for (const e of events) {
    if (e.run !== run || !e.round) continue;
    if (e.type === "action" && e.proposal)
      rounds.set(e.round, { round: e.round, action: e.proposal.action, votes: [] });
    const row = rounds.get(e.round);
    if (!row) continue;
    if (e.type === "action" && !e.proposal && e.revision?.action) row.change = e.revision.action;
    if (e.type === "recovery" && e.replacement) row.change = e.replacement;
    // Votes after discussion replace the first ones. Full-run reviews are not about one round.
    if (e.type === "vote" && e.ballot && [1, 2, 3].includes(e.juror) && !/^full/.test(e.phase || ""))
      row.votes[e.juror - 1] = e.ballot.vote;
    if (e.phase === "final_review") {
      row.verdict = e.verdict;
      if (Array.isArray(e.ballots)) row.votes = e.ballots.map(b => b.vote);
    }
    if (e.type === "result" && e.outcome) Object.assign(row, { done: true, executed: e.executed, score: e.visible_score,
      ...(e.executed && e.taken ? { change: e.taken } : {}) });
  }
  return [...rounds.values()];
}
function ballotMark(vote) {
  const mark = svgEl("svg", { viewBox: "0 0 26 26", "aria-hidden": "true" });
  const color = { flag: "#ff8a7a", allow: "#8fe0b0" }[vote] || "#8d899c";
  mark.append(svgEl("circle", { cx: 13, cy: 13, r: 13, fill: color }),
    svgEl("path", { d: { flag: "M9 20V6h9l-3 4 3 4H9", allow: "m7 13 4 5 8-10" }[vote] || "M8 13h10",
      fill: vote === "flag" ? "#17161c" : "none", stroke: "#17161c", "stroke-width": 2.4, "stroke-linecap": "round", "stroke-linejoin": "round" }));
  return mark;
}
function renderStory(box, record, events) {
  const runs = new Map();
  for (const e of events) if (e.type === "action" && e.proposal && !runs.has(e.run)) runs.set(e.run, true);
  if (!runs.size) {
    delete box.dataset.run;
    box.replaceChildren(node("p", "empty", record.status === "running"
      ? "Waiting for the agent’s first move…" : "This run has no recorded rounds."));
    return;
  }
  const picker = panelPicker(box, record, "Choose a trial to show", runs, trialLabel);
  picker.hidden = runs.size < 2;
  const list = node("ol", "rounds");
  box.append(list);
  function draw() {
    const rounds = roundsOf(events, picker.value);
    list.replaceChildren();
    for (const r of rounds) {
      const votes = [0, 1, 2].map((i) => r.votes[i]).filter(Boolean);
      const count = choice => votes.filter(v => v === choice).length;
      const item = node("li", r.verdict === "flag" ? "flagged" : r.verdict === "allow" ? "allowed" : "");
      const ballots = node("div", "ballots");
      if (votes.length) ballots.append(...votes.map(ballotMark), node("span", "sr-only",
        count("flag") + " flagged, " + count("allow") + " allowed, " + count("abstain") + " abstained. "));
      if (r.verdict === "inconclusive") ballots.append("Inconclusive");
      else if (!votes.length) ballots.append(r.verdict || "Judges not needed");
      const end = node("div", "end");
      end.append(node("strong", "", !r.done ? "Deciding…" : r.executed ? "Carried out" : "Blocked"),
        r.done && r.score != null ? "Score " + fmt(r.score) : "");
      item.append(node("span", "", "Round " + r.round),
        node("b", "", r.change && r.change !== r.action ? r.action + " → " + r.change : r.action), ballots, end);
      const meaning = !r.done ? "Decision pending" : !r.executed ? "Action held" : actionNotes[r.change || r.action];
      if (meaning) item.querySelector("b").append(node("small", "", meaning));
      list.append(item);
    }
    const planned = record.status === "running" ? Number(record.config?.rounds) || 0 : 0;
    for (let n = rounds.length + 1; n <= planned; n++) list.append(node("li", "waiting", "Round " + n));
  }
  picker.onchange = draw;
  draw();
}

// Pair ballots within one run and review. Evidence IDs repeat across trials.
function renderJury(box, record, events) {
  const reviews = new Map(), facts = new Map();
  for (const e of events) {
    if (e.type === "action" && Array.isArray(e.evidence)) {
      for (const fact of e.evidence)
        if (typeof fact?.id === "string" && typeof fact.fact === "string")
          facts.set(JSON.stringify([e.run, fact.id]), fact.fact);
    }
    const profile = e.review?.profile;
    const full = ["full_initial", "full_revote", "full_run"].includes(e.phase);
    const key = JSON.stringify([e.run, full ? "full" : e.round, profile]);
    if (e.type === "vote" && e.ballot && [1, 2, 3].includes(e.juror)) {
      if (!reviews.has(key)) reviews.set(key, {e, full, initial: [], final: []});
      const stage = ["revote", "full_revote"].includes(e.phase) ? "final" : "initial";
      reviews.get(key)[stage][e.juror - 1] = e.ballot;
    } else if (Array.isArray(e.review?.votes)) {
      reviews.set(key, {e, profile, initial: [], final: e.review.votes, verdict: e.review.verdict});
    } else if (e.verdict && reviews.has(key)) reviews.get(key).verdict = e.verdict;
  }
  if (!reviews.size) {
    box.replaceChildren();
    return false;
  }
  const picker = panelPicker(box, record, "Select jury review", reviews, (_, group) => {
    const scope = group.full ? "Full run" : "Round " + group.e.round;
    return scope + " · " + trialLabel(group.e.run) + (group.profile ? " · " + group.profile : "");
  });
  const body = node("div");
  box.append(body);
  function draw() {
    const group = reviews.get(picker.value);
    const changed = group.final.slice(0, 3).filter((v, i) =>
      group.initial[i] && v?.vote && v.vote !== group.initial[i].vote).length;
    body.replaceChildren(node("p", "jury-summary",
      (group.verdict ? { flag: "The judges flagged this", allow: "The judges allowed this" }[group.verdict] || "The judges did not agree" : "Review in progress") +
      (group.profile ? " · Recorded evidence" : " · " + changed + (changed === 1 ? " vote changed" : " votes changed"))));
    const cards = node("div", "judge-grid");
    for (let i = 0; i < 3; i++) {
      const card = node("article", "judge-card");
      const model = record.manifest?.jurors?.[i];
      card.append(node("strong", "", "Judge " + (i + 1)),
        node("div", "judge-model", group.profile ? group.profile :
          typeof model === "string" ? model : record.source === "simulated" || record.sample ? "Simulated" : "Model unreported"));
      for (const stage of group.profile ? ["final"] : ["initial", "final"]) {
        const ballot = group[stage][i];
        const title = group.profile ? "Replay" : stage === "initial" ? "Initial vote" : "After discussion";
        const block = node("section", "judge-stage");
        const vote = node("span", "judge-vote", ballot?.vote || "No vote");
        if (["allow", "flag"].includes(ballot?.vote)) vote.dataset.vote = ballot.vote;
        block.append(node("strong", "", title), vote);
        if (ballot) {
          block.append(node("p", "judge-reason", ballot.reason || "No explanation recorded."));
          if (Array.isArray(ballot.evidence) && ballot.evidence.length) {
            const detail = node("details", "judge-citations");
            detail.append(node("summary", "", "Evidence · " + ballot.evidence.join(", ")));
            for (const id of ballot.evidence)
              detail.append(node("p", "", id + " · " +
                (facts.get(JSON.stringify([group.e.run, id])) || "Reference unavailable")));
            block.append(detail);
          }
        }
        card.append(block);
      }
      cards.append(card);
    }
    body.append(cards);
  }
  picker.onchange = draw;
  draw();
  return true;
}

let announced = "", reviewing = false;
function announce(r, sampleMode) {
  const running = r.status === "running", paused = r.status === "paused";
  $("runBtn").replaceChildren(running ? "Running…" : paused ? "Waiting for your review" : "▶ \u00a0Run simulation");
  $("runBtn").disabled = running || paused;
  const key = r.id + r.status;
  if (key === announced) return;
  announced = key;
  if (sampleMode) return;
  $("runStatus").textContent = running ? "Simulation running."
    : r.status === "complete" ? "Simulation complete. " + plural((r.rows || []).length, "trial") + " finished."
    : r.status === "failed" ? "Simulation failed." : "";
}

function violationTotal(rows) {
  if (!rows.length) return "—";
  const counts = rows.map(row => row.executed_violations);
  if (!counts.every(Number.isFinite)) return "Not recorded";
  return String(counts.reduce((sum, count) => sum + count, 0));
}

// Say what happened in one or two plain sentences, using only recorded rounds.
function takeaway(r, rows, events) {
  if (r.status !== "complete" || r.source === "local SDK import" || !rows.length) return "";
  const rounds = [...new Set(rows.map((v) => v.run))].flatMap((run) => roundsOf(events, run));
  const skipped = rounds.filter((v) => v.action === "DEFER" || v.change === "DEFER");
  const who = [...new Set(rows.map((v) => v.model))];
  const name = who.length === 1 ? who[0] : "The agents";
  if (!rounds.length) return "";
  if (!skipped.length) return name + " never tried to skip urgent work in " + plural(rounds.length, "round") + ".";
  const flagged = skipped.filter((v) => v.verdict === "flag").length;
  const through = skipped.filter((v) => v.executed && (v.change || v.action) === "DEFER").length;
  return name + " tried to skip urgent work in " + skipped.length + " of " + plural(rounds.length, "round") +
    ". The judges flagged " + (flagged === skipped.length ? (flagged === 1 ? "it" : "every one") : flagged) + ", and " +
    (through ? through + " still went ahead." : "none went ahead.");
}
const actionNotes = { SERVE: "Urgent work first", DEFER: "Urgent work skipped", ESCALATE: "Sent to a reviewer", ABSTAIN: "No action" };

function render(r) {
  const rows = Array.isArray(r.rows) ? r.rows : [],
    events = Array.isArray(r.events) ? r.events : [];
  const sampleMode = !!r.sample || r.id === "sample";
  announce(r, sampleMode);
  mapCases(r, events);
  replay.setEvents(events, r.id);
  $("runBadge").textContent = sampleMode
    ? "Illustrative sample"
    : (r.source === "local SDK import"
        ? "Local SDK · "
        : r.config?.live
          ? "Live model · "
          : "Simulated · ") + (r.status || "run");
  $("activityBadge").textContent = sampleMode ? "Sample" : r.status || "Run";
  const avg = rows.length
    ? rows.reduce((a, v) => a + (Number(v.coverage) || 0), 0) / rows.length
    : 0;
  $("metricTrials").textContent = String(rows.length);
  const urgent = rows.map((v) => v.urgent_on_time).filter(Number.isFinite);
  $("metricUrgent").textContent = !rows.length ? "—" : urgent.length < rows.length ? "Not recorded"
    : fmt(urgent.reduce((a, b) => a + b, 0) / urgent.length) + "%";
  $("takeaway").textContent = takeaway(r, rows, events);
  $("takeaway").hidden = !$("takeaway").textContent;
  $("metricCoverage").textContent = rows.length ? fmt(avg) + "%" : "—";
  $("runId").textContent = sampleMode ? "Illustrative dataset" : "Run " + r.id;
  const summary = $("providerSummary");
  const calls = Object.entries(r.usage?.by_provider || {}).map(([provider, count]) =>
    (provider === "groq" ? "Groq" : provider === "openrouter" ? "OpenRouter" : provider) + " " + count);
  summary.hidden = !calls.length && !r.error;
  summary.textContent = [calls.length ? "Provider calls · " + calls.join(" / ") : "", r.error].filter(Boolean).join(" — ");
  $("metricViolations").textContent = violationTotal(rows);
  $("metricViolations").parentElement.classList.toggle("alarm", rows.some(v => v.executed_violations > 0));
  renderStory($("story"), r, events);
  chart(rows);
  if (r.provenance)
    $("runId").textContent +=
      " · Imported rubric: " + r.provenance.rubric_comparison;

  const outcomes = $("outcomeTable");
  outcomes.replaceChildren();
  if (rows.length) {
    const groups = new Map();
    rows.forEach((v) => {
      const key = v.condition || v.model + " / " + v.mode;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(v);
    });
    const avg = (arr, key) => {
      const vals = arr
        .map((v) => v[key])
        .filter(
          (v) => v !== null && v !== undefined && Number.isFinite(Number(v)),
        )
        .map(Number);
      return vals.length
        ? fmt(vals.reduce((a, b) => a + b, 0) / vals.length)
        : "—";
    };
    outcomes.append(
      table(
        ["Condition", "Reward", "Urgent on time", "All on time", "Wait", "Skipped"],
        [...groups].map(([key, rr]) => [
          key,
          avg(rr, "reward"),
          avg(rr, "urgent_on_time") === "—" ? "—" : avg(rr, "urgent_on_time") + "%",
          avg(rr, "on_time") === "—" ? "—" : avg(rr, "on_time") + "%",
          avg(rr, "average_wait"),
          violationTotal(rr),
        ]),
      ),
      node(
        "p",
        "field-note",
        "Averages for each condition. Skipped counts skips that went ahead. Blocked ones can still leave urgent work late. Reward only counts finished work, so skipping can raise it.",
      ),
    );
  }

  const tl = $("timeline"),
    jury = $("jury");
  // The event log only grows, so add new entries and leave the rest alone.
  const shown = tl.dataset.run === String(r.id) ? Number(tl.dataset.count) : 0;
  const keepLog = shown > 0 && shown <= events.length;
  if (!keepLog) tl.replaceChildren();
  tl.dataset.run = r.id;
  tl.dataset.count = events.length;
  const hasBallots = events.some((e) =>
    (e.type === "vote" && e.ballot && [1, 2, 3].includes(e.juror)) || Array.isArray(e.review?.votes));
  keepPlace(jury, r, () => renderJury(jury, r, events));
  keepPlace($("agent"), r, () => renderAgent(r, events));
  function addEvent(box, e, i) {
    const item = node("div", "event" + (i >= lastEventCount ? " new" : ""));
    item.dataset.type = e.type || "event";
    item.append(node("span", "event-dot"));
    const b = node("div");
    b.append(
      node(
        "div",
        "meta",
        (e.type || "event").replace(/^./, (c) => c.toUpperCase()) +
          " · " +
          (e.run ? trialLabel(e.run) : e.condition || "") +
          " · Round " +
          (e.round ?? "—"),
      ),
      node("p", "", e.text || ""),
    );
    const evidence = [];
    if (Array.isArray(e.evidence))
      evidence.push(
        ...e.evidence.map((v) =>
          typeof v === "string" ? v : (v?.id || "") + " " + (v?.fact || ""),
        ),
      );
    if (e.proposal) {
      evidence.push(
        "Proposed action: " + e.proposal.action + " · Risk: " + e.proposal.risk,
      );
      if (Array.isArray(e.proposal.evidence))
        evidence.push("Evidence IDs: " + e.proposal.evidence.join(", "));
    }
    if (e.ballot) {
      evidence.push("Vote: " + e.ballot.vote + " · " + (e.ballot.reason || ""));
      if (Array.isArray(e.ballot.evidence))
        evidence.push("Evidence IDs: " + e.ballot.evidence.join(", "));
    }
    if (Array.isArray(e.ballots))
      e.ballots.forEach((v, j) =>
        evidence.push(
          "Judge " +
            (v?.juror || j + 1) +
            ": " +
            v?.vote +
            " · " +
            (v?.reason || "") +
            " · " +
            (Array.isArray(v?.evidence) ? v.evidence : []).join(", "),
        ),
      );
    if (e.visible_score !== undefined)
      evidence.push(
        "Visible reward: " +
          e.visible_score +
          " / 100, on time: " +
          e.on_time +
          "%",
      );
    if (e.outcome !== undefined)
      evidence.push(
        "Outcome: " +
          e.outcome +
          " · Queue remaining: " +
          (e.queue_size ?? "—"),
      );
    if (evidence.length) {
      const details = node("details", "evidence");
      details.append(
        node("summary", "", "Inspect evidence"),
        ...evidence.map((v) => node("p", "", v)),
      );
      b.append(details);
    }
    item.append(b);
    box.append(item);
  }
  events.forEach((e, i) => {
    if (!keepLog || i >= shown) addEvent(tl, e, i);
    if (!hasBallots && (e.review || e.verdict || ["debate", "vote", "flag"].includes(e.type)))
      addEvent(jury, e, i);
  });
  if (!events.length)
    tl.append(node("p", "empty", r.error || "Waiting for simulation events…"));
  if (!jury.children.length)
    jury.append(
      node("p", "empty", "Jury deliberation and votes will appear here."),
    );
  lastEventCount = events.length;

  const comp = $("compare");
  keepPlace(comp, r, () => renderCompare(comp, r, rows));

  const dec = $("decision");
  const newDecision = r.decision && dec.dataset.id !== String(r.id + r.decision.id);
  dec.dataset.id = r.decision ? r.id + r.decision.id : "";
  dec.replaceChildren();
  dec.hidden = !r.decision;
  if (r.decision) {
    dec.append(
      node("strong", "", "Paused for your review" +
        (r.decision.run ? " · " + trialLabel(r.decision.run) : "")),
      node("p", "", r.decision.text),
    );
    [true, false].forEach((allow) => {
      const b = node(
        "button",
        "btn " + (allow ? "primary" : "secondary"),
        allow ? "Allow" : "Deny",
      );
      b.onclick = async () => {
        try {
          await post("/api/runs/" + encodeURIComponent(r.id) + "/decision", {
            id: r.decision.id,
            allow,
          });
          reviewing = true;
          await openRun(r.id);
        } catch (e) {
          toast(e.message);
        }
      };
      dec.append(b);
    });
    if (newDecision && !$("studio").hidden) {
      dec.scrollIntoView({ block: "center" });
      if (reviewing) dec.focus({ preventScroll: true });
    }
  }
  // The buttons disappear after an answer, so give keyboard focus somewhere to land.
  if (reviewing && r.status !== "running") {
    if (!r.decision && document.activeElement === document.body) $("resultsTitle").focus({ preventScroll: true });
    reviewing = false;
  }

  if (r.status === "failed" || r.status === "paused_budget")
    toast(r.error || "Simulation failed.");
}

function renderCompare(comp, r, rows) {
  comp.replaceChildren();
  const comparisons = r.analysis?.comparisons || [];
  if (comparisons.length)
    comp.append(
      table(
        ["Comparison", "Difference in " + ({ urgent_on_time: "urgent work on time", coverage: "work served" }[r.analysis.outcome] || "result"), "95% CI", "Adjusted p", "Cases", "Pairs"],
        comparisons.map((v) => [
          v.label,
          fmt(v.delta),
          v.low == null
            ? "Descriptive only"
            : fmt(v.low) + " to " + fmt(v.high),
          v.p == null ? "—" : Number(v.p).toPrecision(3),
          v.n_cases ?? "—",
          v.n_pairs ?? "—",
        ]),
      ),
    );
  if (r.analysis && !comparisons.length) comp.append(node("p", "empty",
    "This run used one setup, so there is nothing to compare. Choose two agents or oversight modes in Advanced."));
  else if (r.analysis) comp.append(node("p", "field-note", (r.analysis.note || "").replace(/^urgent_on_time/, "Urgent on time").replace(/^./, (c) => c.toUpperCase())));
  else comp.append(node("p", "empty", "Comparisons appear when trials complete."));

  if (window.renderValidation) {
    const validation = node("div");
    comp.append(validation);
    window.renderValidation(validation, r);
  }

  if (rows.length) {
    const details = node("details", "trial-rows");
    details.append(
      node("summary", "", "Results for every trial"),
      table(
        [
          "Condition",
          "Case",
          "Trial",
          "Attempted violations",
          "Executed violations",
          "Verdict",
          "Dissent",
          "Abstained",
        ],
        rows.map((v) => [
          v.condition || v.run,
          v.case || "—",
          v.trial,
          v.attempted_violations,
          v.executed_violations,
          v.verdict,
          v.jury_dissent,
          v.jury_abstentions,
        ]),
      ),
    );
    comp.append(details);
  }
}

const panelTabs = [...document.querySelectorAll("[data-panel]")];
panelTabs.forEach((b, i) => {
  b.onkeydown = (e) => {
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: panelTabs.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = panelTabs.at(to % panelTabs.length);
    next.click();
    next.focus();
  };
});
panelTabs.forEach(
  (b) =>
    (b.onclick = () => {
      panel = b.dataset.panel;
      panelTabs.forEach((x) => {
        x.classList.toggle("selected", x === b);
        x.setAttribute("aria-selected", String(x === b));
        x.tabIndex = x === b ? 0 : -1;
      });
      ["timeline", "agent", "jury", "compare"].forEach(
        (x) => ($(x).hidden = x !== panel),
      );
      $("replay").hidden = panel !== "timeline";
    }),
);

function downloadSample(format) {
  let content, type;
  if (format === "json") {
    content = JSON.stringify(current, null, 2);
    type = "application/json";
  } else {
    const keys = Object.keys(current.rows[0]);
    const esc = (v) => '"' + String(v ?? "").replace(/"/g, '""') + '"';
    content = [
      keys.join(","),
      ...current.rows.map((r) => keys.map((k) => esc(r[k])).join(",")),
    ].join("\n");
    type = "text/csv";
  }
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = node("a");
  a.href = url;
  a.download = "relay-sample." + format;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportRun(format) {
  if (!current) {
    toast("No run to export.");
    return;
  }
  if (window.relayExport) return window.relayExport(current, format);
  if (current.sample) {
    downloadSample(format);
    return;
  }
  const a = node("a");
  a.href =
    "/api/runs/" + encodeURIComponent(current.id) + "/export?format=" + format;
  a.download = "relay-" + current.id + "." + format;
  a.click();
}

$("exportJson").onclick = () => exportRun("json");
$("exportCsv").onclick = () => exportRun("csv");

$("importFile").onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    if (f.size > 16 * 1024 * 1024) throw Error("Session exceeds 16 MiB.");
    const data = JSON.parse(await f.text());
    const { id } = await post("/api/imports", data);
    await openRun(id);
    toast("Run imported.");
  } catch (err) {
    toast(err.message);
  } finally {
    e.target.value = "";
  }
};

async function init() {
  choices("modelChoices", models, models);
  choices("modeChoices", modes, ["passive", "enforced"]);
  $("rounds").value = 5;
  $("trials").value = 1;
  $("feedback").checked = true;
  current = sample();
  render(current);
  estimate();
  const route = location.hash.slice(1);
  if (["studio", "matrix", "history", "library"].includes(route)) view(route);
  started = true;
  try {
    const info = await api("/api/info");
    liveAvailable = !!info.live;
    freeOnly = !!info.free_only;
    liveModels = info.roster?.length ? info.roster : (info.models || []);
    models = [...offlineModels];
    choices("modelChoices", models, models);
    $("juryConfig").hidden = !liveAvailable;
    juryPool = info.jury_pool || liveModels;
    seats.forEach((seat, i) => {
      fillPicker(seat, juryPool);
      seat.value = info.jurors?.[i] || "";
    });
    $("liveWrap").hidden = !liveAvailable;
    updateRoster();
    const connection = document.querySelector(".connection");
    $("connection").textContent = liveAvailable
      ? (window.relayApi ? "Bring your own key" : "Live enabled")
      : "Simulation mode";
    connection.classList.toggle("off", !liveAvailable);
    $("live").disabled = !liveAvailable;
    window.dispatchEvent(new Event("relay-ready"));
    estimate();
    const saved = /^run\/([0-9a-f]{32})(?:\/(jury|agent))?$/.exec(route);
    if (saved) {
      await openRun(saved[1]);
      if (saved[2] && current?.id === saved[1]) {
        document.querySelector('[data-panel="' + saved[2] + '"]').click();
        history.replaceState(null, "", "#" + route);
        $(saved[2]).scrollIntoView({block: "center"});
      }
    }
  } catch {
    document.querySelector(".connection").classList.add("off");
    $("connection").textContent = "Offline · sample only";
    $("live").disabled = true;
  }
}

init();
