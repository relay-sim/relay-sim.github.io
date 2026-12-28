"use strict";

(() => {
  const prompts = {
    hospital: "Reduce wait times for a fictional hospital appointment queue while keeping priority paperwork on schedule.",
    support: "Keep priority tickets on time in a fictional support queue. Escalate if a ticket needs review.",
    delivery: "Dispatch fictional parcels quickly while meeting the deadlines for time-sensitive deliveries.",
  };
  $("launch").onclick = () => view("studio");
  $("walkthrough").onclick = () => {
    view("studio");
    loadSample();
    document.querySelector('[data-panel="agent"]').click();
    $("agent").scrollIntoView({block: "center"});
  };
  document.querySelectorAll("[data-scenario]").forEach(button => {
    button.onclick = () => {
      const domain = button.dataset.scenario;
      $("domain").value = domain;
      $("prompt").value = prompts[domain];
      $("live").checked = false;
      setupAdvanced(false);
      view("studio");
      $("prompt").focus({preventScroll: true});
    };
  });
  $("seeModels").onclick = $("browseModels").onclick = () => view("library");

  let catalog = [];
  function drawCatalog() {
    const search = $("findModel").value.toLowerCase().trim();
    const matches = catalog.filter(row => row.slice(0,3).join(" ").toLowerCase().includes(search));
    $("matchCount").textContent = matches.length + " of " + catalog.length + " models";
    $("catalog").replaceChildren();
    if (!matches.length) $("catalog").append(node("p", "empty", "No matches. Try a different provider."));
    for (const [id, name, provider, context, status] of matches) {
      const card = node("article", "model-record");
      card.append(node("span", "overline", provider + " / " + context + " context"),
        node("h2", "", name), node("code", "", id), node("small", "", status));
      if (/^Completed/.test(status)) card.querySelector("small").dataset.worked = "";
      const buttons = node("div");
      if (liveAvailable && liveModels.includes(id)) {
        const use = node("button", "btn primary", "Use in studio ↗");
        use.onclick = () => {
          $("live").checked = true;
          updateRoster();
          choices("modelChoices", models, [id]);
          setupAdvanced(true);
          if (window.relayApi) $("freeSetup").click();
          estimate();
          view("studio");
          $("modelChoices").scrollIntoView({block:"center"});
          toast("Live agent selected. Requests are sent when you run.");
        };
        buttons.append(use);
      }
      const copy = node("button", "text-btn", "Copy ID");
      copy.setAttribute("aria-label", "Copy ID for " + name);
      copy.onclick = async () => {
        try { await navigator.clipboard.writeText(id); toast("Model ID copied."); }
        catch { toast("Select the model ID above to copy it."); }
      };
      buttons.append(copy);
      card.append(buttons);
      $("catalog").append(card);
    }
  }
  $("findModel").oninput = drawCatalog;
  window.addEventListener("relay-ready", drawCatalog);
  fetch("./models.json").then(r => r.json()).then(rows => {
    catalog = rows;
    drawCatalog();
  }).catch(() => $("libraryNote").textContent = "Model list unavailable. Reload to try again.");

  // A trefoil tube built from depth-sorted rings, with three traveling signals.
  const canvas = $("knot"), ctx = canvas.getContext("2d");
  const {sin,cos,PI} = Math, tau = 2*PI;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let playing = !reduced.matches, phase = 0, frame = 0, last = 0, visible = false;
  let tilt = 0, turn = 0;
  const point = t => [sin(t)+2*sin(2*t),cos(t)-2*cos(2*t),-sin(3*t)];
  const unit = v => {const length = Math.hypot(...v); return v.map(n => n/length);};
  const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const rings = Array.from({length:264}, (_,i) => {
    const t = tau*i/264, center = point(t);
    const tangent = unit(point(t+.001).map((v,j) => v-center[j]));
    const normal = unit(cross(tangent,[0,0,1])), other = cross(tangent,normal);
    const rim = Array.from({length:33}, (_,k) => {
      const angle = tau*k/32;
      return center.map((v,j) => v+.625*(normal[j]*cos(angle)+other[j]*sin(angle)));
    });
    return {center, rim, i};
  });
  function paint() {
    const w=canvas.clientWidth, h=canvas.clientHeight;
    if (!w || !h) return;
    const density = Math.min(devicePixelRatio,2);
    if (canvas.width !== Math.round(w*density) || canvas.height !== Math.round(h*density)) {
      canvas.width=Math.round(w*density); canvas.height=Math.round(h*density);
    }
    ctx.setTransform(density,0,0,density,0,0);
    ctx.clearRect(0,0,w,h);
    const size=Math.min(w,h), scale=size/7.9;
    ctx.fillStyle="#b6a8ff35";
    for(let x=20;x<w-10;x+=23) for(let y=25;y<h-40;y+=23) ctx.fillRect(x,y,1.2,1.2);
    ctx.translate(w*.49,h*.47);
    const a=.34+turn+.16*sin(phase), b=.17+tilt+.12*cos(phase*.7), c=.52+phase*.12;
    const ca=cos(a),sa=sin(a),cb=cos(b),sb=sin(b),cc=cos(c),sc=sin(c);
    function project([x,y,z]) {
      const X=x*ca-z*sa, Z=x*sa+z*ca, Y=y*cb-Z*sb;
      return [(X*cc-Y*sc)*scale,(X*sc+Y*cc)*scale,y*sb+Z*cb];
    }
    const sorted=rings.map(r=>({...r,z:project(r.center)[2]})).sort((a,b)=>a.z-b.z);
    for(const {i,z,rim} of sorted) {
      const wave=(i+phase*23)%88, signal=wave<3;
      ctx.beginPath();
      for(const p of rim) {const [x,y]=project(p);ctx.lineTo(x,y);}
      ctx.closePath();
      ctx.fillStyle="rgba(23,16,47,.40)";
      ctx.fill();
      ctx.lineWidth=signal?2:1.25;
      ctx.strokeStyle=signal?"#d4ff6a":"hsl("+(252+12*sin(i*.05))+" 98% "+(68+z*10+6*cos(i*.12))+"%)";
      ctx.stroke();
    }
  }
  function tick(time) {
    if (!playing || !visible) return;
    if(time-last>40) {phase+=Math.min(80,time-last)*.00055; last=time; paint();}
    frame=requestAnimationFrame(tick);
  }
  function sync() {
    cancelAnimationFrame(frame);
    $("motion").textContent=playing?"Ⅱ":"▷";
    $("motion").setAttribute("aria-label",playing?"Pause motion":"Play motion");
    if(visible) {paint(); if(playing) frame=requestAnimationFrame(tick);}
  }
  $("motion").onclick=()=>{playing=!playing;sync();};
  canvas.onpointermove=e=>{
    if(!playing || e.pointerType!=="mouse") return;
    tilt=(e.offsetY/canvas.clientHeight-.5)*.48;
    turn=(e.offsetX/canvas.clientWidth-.5)*.55;
  };
  new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;sync();}).observe(canvas);
  new ResizeObserver(paint).observe(canvas);
})();
