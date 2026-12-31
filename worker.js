"use strict";
importScripts("./pyodide.js");
const endpoint = new Map([
  ["https://api.groq.com/openai/v1/chat/completions", "groq"],
  ["https://openrouter.ai/api/v1/chat/completions", "router"]
]);
let active;
self.providerPost = (url, body) => {
  const provider = endpoint.get(url);
  if (!provider || !active.keys?.[provider]) throw Error("Missing provider key.");
  const req = new XMLHttpRequest();
  req.open("POST", url, false);
  req.setRequestHeader("Content-Type", "application/json");
  req.setRequestHeader("Authorization", "Bearer " + active.keys[provider]);
  try { req.send(body); } catch { return '{"status":0}'; }
  return JSON.stringify({status:req.status, text:req.responseText, retry:req.getResponseHeader("retry-after")});
};
self.emitEvent = raw => postMessage({id:active.id,event:JSON.parse(raw)});
self.decideAction = (run,text) => {
  if (active.answers?.length) return active.answers.shift();
  active.decision = {run,text};
  throw Error("Awaiting review");
};
async function init() {
  const py = await loadPyodide({indexURL:new URL("./", location.href).href});
  const files = ["engine","analytics","matrix","jury_metrics","relay_sdk","safety","runtime","transport"];
  await Promise.all(files.map(async name => {
    const res = await fetch("./"+name+".txt");
    if (!res.ok) throw Error("Missing runtime module " + name);
    py.FS.writeFile((name === "transport" ? "httpx" : name)+".py", await res.text());
  }));
  const catalog = await (await fetch("./models.json")).json();
  py.globals.set("catalog_json",JSON.stringify(catalog));
  py.runPython(`
import json, os, engine, runtime
free = [row[0] for row in json.loads(catalog_json) if row[0].endswith(":free")]
os.environ.update(RELAY_ENABLE_LIVE="1", RELAY_FREE_ONLY="1", RELAY_GROQ_JURY="1",
    LAB_API_KEY="browser", GROQ_API_KEY="browser", LAB_BASE_URL="https://openrouter.ai/api/v1",
    LAB_AGENT_MODELS=",".join([*free, *engine.GROQ_JUDGES, engine.GROQ_AGENT]),
    LAB_MODEL=free[0], LAB_JUDGES=",".join(free[:3]), RELAY_THIRD_JUDGE=free[0],
    LAB_INPUT_USD_PER_MILLION="0", LAB_OUTPUT_USD_PER_MILLION="0")
def dispatch(method, raw):
    try:
        fn = {"run":runtime.run,"estimate":runtime.estimate,"preview":runtime.preview,"import_session":runtime.import_session}[method]
        return json.dumps({"result":fn(json.loads(raw))}, allow_nan=False)
    except (ValueError, TypeError) as exc:
        return json.dumps({"error":str(exc)})
`);
  return py.globals.get("dispatch");
}
const ready = init();
// Route async startup failures to the parent's worker.onerror, even before the first request.
ready.catch(error => self.reportError(error));
self.onmessage = async ({data}) => {
  try {
    const dispatch = await ready;
    active = data;
    const message = JSON.parse(dispatch(data.method,JSON.stringify(data.data)));
    postMessage({id:data.id, ...(active.decision ? {decision:active.decision} : message)});
  } catch (err) {
    postMessage({id:data.id,error:"The browser engine failed to load or run. Refresh or use the local app."});
    if (!data.keys) console.error(err.message);
  } finally { active = null; }
};
