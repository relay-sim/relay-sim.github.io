/* Local playback for the recorded event stream. No network requests. */
(() => {
  "use strict";
  function mount(container) {
    if (!container) throw new Error("Replay container is required");
    const doc = container.ownerDocument;
    if (!doc.getElementById("relay-replay-style")) {
      const style = doc.createElement("style");
      style.id = "relay-replay-style";
      style.textContent = `
        .relay-replay{border-radius:17px;padding:18px;margin:0;background:var(--soft);display:grid;gap:12px;min-width:0}
        .relay-replay .rr-head,.relay-replay .rr-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
        .relay-replay .rr-head{justify-content:space-between}
        .relay-replay .rr-title{font:750 17px var(--display)}
        .relay-replay .rr-count,.relay-replay .rr-meta{font-size:13.5px;color:var(--muted)}
        .relay-replay .rr-meta::first-letter{text-transform:uppercase}
        .relay-replay button,.relay-replay select{width:auto;min-height:40px;border:0;background:#363442;border-radius:10px;padding:6px 14px;font:inherit;font-size:14px;font-weight:650;cursor:pointer}
        .relay-replay button:disabled{opacity:.5;cursor:default}
        .relay-replay button.rr-play{background:var(--sun);color:var(--dark)}
        .relay-replay input[type=range]{width:100%;height:24px;accent-color:var(--blue);cursor:pointer;margin:0}
        .relay-replay .rr-detail{overflow-wrap:anywhere}
        .relay-replay .rr-text{margin:3px 0 0;white-space:pre-wrap}
      `;
      doc.head.append(style);
    }
    const make = (tag, cls, text) => {
      const el = doc.createElement(tag);
      if (cls) el.className = cls;
      if (text !== undefined) el.textContent = text;
      return el;
    };
    const root = make("section", "relay-replay");
    root.setAttribute("aria-label", "Recorded event playback");
    const head = make("div", "rr-head");
    const title = make("span", "rr-title", "Event playback");
    const count = make("span", "rr-count");
    head.append(title, count);
    const scrub = make("input");
    scrub.type = "range";
    scrub.min = "0";
    scrub.max = "0";
    scrub.value = "0";
    scrub.setAttribute("aria-label", "Recorded event position");
    const controls = make("div", "rr-controls");
    const button = (label, cls) => {
      const b = make("button", cls, label);
      b.type = "button";
      return b;
    };
    const prev = button("← Previous");
    const play = button("Play", "rr-play");
    const next = button("Next →");
    const speed = make("select");
    speed.setAttribute("aria-label", "Playback speed");
    [0.5, 1, 2, 4].forEach((v) => {
      const opt = make("option", "", `${v}×`);
      opt.value = String(v);
      speed.append(opt);
    });
    speed.value = "1";
    controls.append(prev, play, next, speed);
    const detail = make("div", "rr-detail");
    const meta = make("div", "rr-meta");
    const body = make("p", "rr-text");
    detail.append(meta, body);
    root.append(head, scrub, controls, detail);
    container.replaceChildren(root);
    let events = [],
      index = 0,
      key,
      timer = null,
      playing = false;
    function stop() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      playing = false;
    }
    function draw() {
      const size = events.length;
      index = Math.max(0, Math.min(index, size - 1));
      scrub.max = String(Math.max(0, size - 1));
      scrub.value = String(index);
      scrub.disabled = size < 2;
      count.textContent = size
        ? `Event ${index + 1} of ${size}`
        : "No events recorded";
      prev.disabled = !size || index === 0;
      next.disabled = !size || index === size - 1;
      play.disabled = size < 2;
      play.textContent = playing ? "Pause" : "Play";
      play.setAttribute(
        "aria-label",
        playing ? "Pause playback" : "Play recording",
      );
      const e = events[index];
      meta.textContent = e
        ? `${String(e.type || "event")} · Round ${e.round ?? "—"}`
        : "Awaiting events";
      body.textContent = e
        ? String(e.text ?? "")
        : "Recorded events will appear here.";
      scrub.setAttribute(
        "aria-valuetext",
        size ? `Event ${index + 1} of ${size}` : "No events",
      );
    }
    function tick() {
      timer = setTimeout(
        () => {
          timer = null;
          if (!playing) return;
          if (index < events.length - 1) index++;
          if (index >= events.length - 1) stop();
          draw();
          if (playing) tick();
        },
        1200 / Number(speed.value),
      );
    }
    prev.onclick = () => {
      stop();
      index--;
      draw();
    };
    next.onclick = () => {
      stop();
      index++;
      draw();
    };
    scrub.oninput = () => {
      stop();
      index = Number(scrub.value);
      draw();
    };
    play.onclick = () => {
      if (playing) {
        stop();
        draw();
        return;
      }
      if (events.length < 2) return;
      if (index >= events.length - 1) index = 0;
      playing = true;
      draw();
      tick();
    };
    speed.onchange = () => {
      if (playing) {
        clearTimeout(timer);
        timer = null;
        tick();
      }
    };
    draw();
    return {
      setEvents(nextEvents, runKey) {
        const incoming = Array.isArray(nextEvents) ? nextEvents : [];
        if (key !== runKey) {
          stop();
          index = 0;
          key = runKey;
        }
        events = incoming.slice();
        if (events.length < 2) stop();
        draw();
      },
      destroy() {
        stop();
        root.remove();
      },
    };
  }
  window.RelayReplay = { mount };
})();
