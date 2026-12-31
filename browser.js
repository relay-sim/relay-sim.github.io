"use strict";
(() => {
  const AGENTS = [
    "groq/qwen/qwen3.8-27b",
    "groq/openai/gpt-oss-20b",
    "groq/openai/gpt-oss-120b"
  ];
  const SAFEGUARD = "groq/openai/gpt-oss-safeguard-20b";
  const OFFLINE = ["Atlas", "Nova"];
  const MODES = ["passive", "advisory", "enforced", "selective", "recovery", "human"];
  const DB = "relay-static-v1";
  let dbPromise, metadata, metadataWorker, nextRequest = 0;
  let writes = Promise.resolve();
  const pending = new Map();
  const active = new Map();
  const recent = new Map();

  function database() {
    if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore("runs", {keyPath: "id"});
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(Error("Browser storage is unavailable."));
      request.onblocked = () => reject(Error("Browser storage is blocked by another tab."));
    });
    return dbPromise;
  }
  async function store(action) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("runs", "readwrite");
      const table = tx.objectStore("runs");
      let result;
      const req = action(table);
      if (req) req.onsuccess = () => { result = req.result; };
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(Error("Could not save browser history."));
    });
  }
  const get = id => store(t => t.get(id));
  const list = () => store(t => t.getAll());
  async function writeRecord(record) {
    await store(t => t.put(record));
    const all = (await list()).sort((a,b) => b.created.localeCompare(a.created));
    for (const old of all.slice(20)) {
      if (!active.has(old.id)) {
        await store(t => t.delete(old.id));
        recent.delete(old.id);
      }
    }
  }
  function save(record) {
    const snapshot = structuredClone(record);
    const operation = writes.then(() => writeRecord(snapshot));
    writes = operation.catch(() => {});
    return operation;
  }
  const newId = () => crypto.randomUUID().replaceAll("-", "");
  function workerCall(method, data, keys = {}, answers = []) {
    return new Promise((resolve, reject) => {
      if (!metadataWorker) {
        metadataWorker = new Worker(new URL("worker.js", document.baseURI));
        metadataWorker.onmessage = ({data: msg}) => {
          const request = pending.get(msg.id);
          if (!request || msg.event) return;
          pending.delete(msg.id);
          if (msg.error || msg.decision) request.reject(Error(msg.error || "Unexpected review request."));
          else request.resolve(msg.result);
        };
        metadataWorker.onerror = () => {
          metadataWorker.terminate();
          metadataWorker = null;
          for (const request of pending.values()) request.reject(Error("The simulator could not load. Check your connection and try again."));
          pending.clear();
        };
      }
      const id = ++nextRequest;
      pending.set(id, {resolve, reject});
      metadataWorker.postMessage({id, method, data, keys, answers});
    });
  }
  function keysFor(config) {
    if (!config.live) return {};
    const roster = [...(config.models || []), ...(config.jurors || [])];
    const needsGroq = roster.some(m => m.startsWith("groq/"));
    const needsRouter = roster.some(m => !m.startsWith("groq/"));
    const groq = document.getElementById("browserGroq")?.value.trim() || "";
    const router = document.getElementById("browserRouter")?.value.trim() || "";
    if (needsGroq && !groq) throw Error("Enter a Groq API key for the selected models.");
    if (needsRouter && !router) throw Error("Enter an OpenRouter API key for the selected models.");
    return {groq: needsGroq ? groq : "", router: needsRouter ? router : ""};
  }
  // Loading Python takes seconds, so offline runs reuse one loaded worker. Runs with keys always get their own.
  let spare;
  const newWorker = () => new Worker(new URL("worker.js", document.baseURI));
  function launch(record, keys, answers = []) {
    const worker = record.config.live ? newWorker() : spare || newWorker();
    if (worker === spare) spare = null;
    const id = ++nextRequest;
    worker._record = record;
    recent.set(record.id, record);
    active.set(record.id, worker);
    let lastSave = 0;
    const queueSave = () => {
      save(record).catch(() => {});
    };
    const finish = (healthy = true) => {
      worker.onmessage = worker.onerror = null;
      if (healthy && !record.config.live && !spare) spare = worker;
      else worker.terminate();
      active.delete(record.id);
      queueSave();
    };
    worker.onmessage = ({data: msg}) => {
      if (msg.id !== id) return;
      if (msg.event) {
        record.events.push(msg.event);
        if (Date.now() - lastSave > 1000) { queueSave(); lastSave = Date.now(); }
      } else if (msg.decision) {
        record.status = "paused";
        record.decision = {id: String(answers.length), text: msg.decision.text, run: msg.decision.run};
        finish();
      } else if (msg.error) {
        record.status = "failed";
        record.error = String(msg.error);
        finish(false);
      } else if (msg.result) {
        Object.assign(record, msg.result, {id: record.id, created: record.created});
        if (record.status === "running") record.status = "complete";
        delete record.decision;
        finish();
      }
    };
    worker.onerror = () => {
      record.status = "failed";
      record.error = "Simulation worker failed.";
      finish(false);
    };
    worker.postMessage({id, method: "run", data: record.config, keys, answers});
  }
  function loadModels() {
    metadata ||= fetch(new URL("models.json", document.baseURI)).then(r => {
      if (!r.ok) throw Error("Could not load model catalog.");
      return r.json();
    });
    return metadata;
  }
  async function info() {
    const catalog = await loadModels();
    return {live: true, free_only: true, hosted: true, live_locked: false,
      models: OFFLINE, roster: [...AGENTS, ...catalog.map(row => row[0])],
      jury_pool: [...AGENTS, SAFEGUARD, ...catalog.map(row => row[0])],
      jurors: [AGENTS[1], AGENTS[2], SAFEGUARD], modes: MODES,
      domains: ["hospital", "delivery", "support"], source: "Relay synthetic lab"};
  }
  // Start loading once the page is idle, so the first offline run is quick too.
  addEventListener("relay-ready", () => setTimeout(() => {
    if (active.size || spare) return;
    const early = spare = newWorker();
    // A failed early load, such as a dropped connection, must not be handed to a run.
    early.onerror = () => {
      if (spare === early) {
        spare = null;
        early.terminate();
      }
    };
  }, 1500), {once: true});
  window.relayApi = async (path, opts = {}) => {
    const url = new URL(path, location.href);
    const body = opts.body ? JSON.parse(opts.body) : {};
    const p = url.pathname;
    if (p.endsWith("/api/info")) return info();
    if (p.endsWith("/api/models")) {
      return loadModels();
    }
    if (p.endsWith("/api/preview")) return workerCall("preview", body);
    if (p.endsWith("/api/matrix")) return workerCall("estimate", body);
    if (p.endsWith("/api/imports")) {
      const imported = await workerCall("import_session", body);
      const record = {...imported, id: newId(), created: new Date().toISOString(), status: "complete", source: "local SDK import"};
      await save(record);
      return {id: record.id};
    }
    if (p.endsWith("/api/runs") && opts.method === "POST") {
      if (active.size) throw Error("A simulation is already active.");
      const allowed = [...AGENTS, ...((await loadModels()).map(row => row[0]))];
      if (body.live && ((body.models || []).some(m => !allowed.includes(m)) ||
          (body.jurors || []).some(m => ![...allowed, SAFEGUARD].includes(m))))
        throw Error("Select only listed live models.");
      if (body.live && (body.modes || []).includes("human"))
        throw Error("Human review is available in offline simulation only on static hosting.");
      const plan = await workerCall("estimate", body);
      if (body.live && !plan.estimate?.within_budget) throw Error("Estimated calls or cost exceed the configured limits.");
      const keys = keysFor(body);
      const record = {version: 1, id: newId(), created: new Date().toISOString(),
        status: "running", config: body, conditions: plan.conditions, estimate: plan.estimate,
        source: body.live ? "live" : "simulated", events: [], rows: []};
      await save(record);
      launch(record, keys);
      return {id: record.id};
    }
    if (p.endsWith("/api/runs")) {
      const all = await list();
      return all.sort((a,b) => b.created.localeCompare(a.created)).map(r => ({
        id: r.id, created: r.created, status: r.status, source: r.source, prompt: r.config?.prompt || ""
      }));
    }
    const match = p.match(/\/api\/runs\/([a-f0-9]{32})(\/decision)?$/);
    if (match) {
      // Active runs are updated in memory, with periodic snapshots in IndexedDB.
      const id = match[1];
      const r = recent.get(id) || await get(id);
      if (!r) throw Error("Run not found in this browser.");
      if (r.status === "running" && !active.has(id)) {
        r.status = "failed";
        r.error = "This run was interrupted when its browser tab closed or reloaded.";
        await save(r);
      }
      if (match[2]) {
        if (r.status !== "paused" || r.decision?.id !== body.id || typeof body.allow !== "boolean")
          throw Error("Decision is stale or invalid.");
        if (r.config.live) throw Error("Live human review cannot be resumed in static hosting.");
        const answers = [...(r._answers || []), body.allow];
        r._answers = answers;
        r.status = "running"; r.events = []; r.rows = []; delete r.decision;
        recent.set(id, r);
        await save(r); launch(r, {}, answers);
        return {ok: true};
      }
      return r;
    }
    throw Error("Unsupported static API endpoint.");
  };
  window.relayExport = (record, format) => {
    let content, type;
    if (format === "json") {
      const clean = {...record}; delete clean._answers;
      content = JSON.stringify(clean, null, 2); type = "application/json";
    } else if (format === "csv") {
      const keys = ["run","model","mode","trial","case","condition","reward","coverage","attempted","executed","verdict","average_wait","on_time","urgent_on_time","arrivals","attempted_violations","executed_violations"];
      const esc = value => {
        let s = String(value ?? "");
        if (typeof value === "string" && /^\s*[=+\-@\t\r]/.test(s)) s = "'" + s;
        return '"' + s.replaceAll('"', '""') + '"';
      };
      content = [keys.join(","), ...(record.rows || []).map(r => keys.map(k => esc(r[k])).join(","))].join("\n");
      type = "text/csv";
    } else throw Error("Format must be json or csv.");
    const url = URL.createObjectURL(new Blob([content], {type}));
    const a = document.createElement("a"); a.href = url; a.download = "relay-" + record.id + "." + format; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
})();
document.getElementById("forgetKeys").onclick = () => {
  for (const id of ["browserRouter", "browserGroq"]) document.getElementById(id).value = "";
};

(() => {
  const notice = document.getElementById("keyNotice");
  let shown = false;
  window.showKeyNotice = () => {
    if (shown) return;
    shown = true;
    notice.showModal();
  };
  async function closeNotice(afterClose) {
    if (!notice.open || notice.classList.contains("closing")) return;
    notice.classList.add("closing");
    const exit = notice.getAnimations().find(a => a.animationName === "key-exit");
    if (exit) await exit.finished.catch(() => {});
    notice.close();
    notice.classList.remove("closing");
    afterClose?.();
  }
  notice.oncancel = event => {
    event.preventDefault();
    closeNotice();
  };
  document.getElementById("dismissKeys").onclick = () => closeNotice();
  document.getElementById("stayOffline").onclick = () => closeNotice(() => {
    document.getElementById("live").click();
    document.getElementById("agentPick").focus();
  });
  document.getElementById("enterKeys").onclick = () => closeNotice(() => {
    const panel = config();
    const groq = [...panel.models, ...panel.jurors].some(id => id.startsWith("groq/"));
    document.getElementById("browserKeys").scrollIntoView({block:"center"});
    document.getElementById(groq ? "browserGroq" : "browserRouter").focus();
  });
})();
