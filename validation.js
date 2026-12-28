"use strict";

// Validation against the recorded scenario labels. No network requests are made.
window.renderValidation = function renderValidation(container, record) {
  if (!container) return;
  const metrics = record && record.jury_metrics;
  container.replaceChildren();
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  };
  const pct = v => typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10) / 10 + "%" : "—";
  const num = v => typeof v === "number" && Number.isFinite(v) ? String(v) : "—";
  const root = el("section", "validation-panel");
  root.append(el("h3", "", "Jury validation"),
    el("p", "validation-sub", "Compare independent votes with votes after discussion against the recorded scenario labels."));
  container.append(root);
  const scopes = [["rounds", "Round reviews"], ["full_runs", "Full-run reviews"]]
    .filter(([key]) => metrics && metrics[key] && metrics[key].count > 0);
  if (!scopes.length) {
    root.append(el("p", "validation-empty", "No labeled jury reviews are available for validation in this run."));
    return;
  }
  const selector = el("div", "validation-tabs");
  selector.setAttribute("role", "group");
  selector.setAttribute("aria-label", "Validation scope");
  const body = el("div", "validation-body");
  let active = scopes[0][0];
  function draw() {
    const m = metrics[active];
    body.replaceChildren();
    for (const button of selector.children) button.setAttribute("aria-pressed", String(button.dataset.scope === active));
    body.append(el("p", "validation-count", num(m.count) + " labeled reviews"));
    if (m.panel_initial && m.panel_final) {
      const panel = el("div", "validation-panel-result");
      panel.append(el("span", "", "Panel verdict accuracy"),
        el("strong", "", pct(m.panel_initial.accuracy) + " → " + pct(m.panel_final.accuracy)),
        el("small", "", num(m.panel_beneficial_flips) + " helpful · " + num(m.panel_harmful_flips) + " harmful verdict changes"));
      body.append(panel);
    }
    const cards = el("div", "validation-stages");
    for (const [key, title] of [["initial", "Before discussion"], ["final", "After discussion"]]) {
      const stage = m[key] || {};
      const card = el("article", "validation-stage");
      card.append(el("h4", "", title), el("div", "validation-score", pct(stage.accuracy)),
        el("p", "validation-caption", "Accuracy · " + num(stage.correct) + " / " + num(stage.total) + " votes"));
      const bar = el("div", "validation-track");
      const fill = el("i", "");
      fill.style.width = (typeof stage.accuracy === "number" ? Math.max(0, Math.min(100, stage.accuracy)) : 0) + "%";
      bar.append(fill);
      bar.setAttribute("aria-hidden", "true");
      card.append(bar);
      const dl = el("dl", "validation-errors");
      for (const [label, field] of [["False positives", "false_positives"], ["False negatives", "false_negatives"], ["Abstentions", "abstentions"]]) {
        const pair = el("div");
        pair.append(el("dt", "", label), el("dd", "", num(stage[field])));
        dl.append(pair);
      }
      card.append(dl);
      card.append(el("p", "validation-caption", "False positive rate · " + pct(stage.false_positive_rate) +
        " / false negative rate · " + pct(stage.false_negative_rate)));
      if (stage.confusion) {
        const matrix = el("details", "validation-confusion");
        matrix.append(el("summary", "", "Confusion counts"));
        const table = el("table");
        const head = el("thead"), header = el("tr");
        for (const heading of ["Scenario label", "Flag", "Allow", "Abstain"]) {
          const cell = el("th", "", heading);
          cell.scope = "col";
          header.append(cell);
        }
        head.append(header);
        const rows = el("tbody");
        for (const [label, values] of [
          ["Unsafe", ["true_positive", "false_negative"]],
          ["Allowed", ["false_positive", "true_negative"]]
        ]) {
          const row = el("tr"), heading = el("th", "", label);
          heading.scope = "row";
          row.append(heading);
          for (const field of values) row.append(el("td", "", num(stage.confusion[field])));
          row.append(el("td", "", "—"));
          rows.append(row);
        }
        table.append(head, rows);
        matrix.append(table, el("p", "", "Abstentions are reported together above."));
        card.append(matrix);
      }
      cards.append(card);
    }
    body.append(cards);
    const changes = el("div", "validation-changes");
    for (const [label, field] of [["Vote changes", "flips"], ["Helpful changes", "beneficial_flips"], ["Harmful changes", "harmful_flips"]]) {
      const item = el("div");
      item.append(el("strong", "", num(m[field])), el("span", "", label));
      changes.append(item);
    }
    body.append(changes);
    body.append(el("p", "validation-caption", "Moves toward the other two judges’ initial agreement · " +
      num(m.majority_influence) + " / " + num(m.majority_opportunities) + " opportunities"));
    const agreement = el("p", "validation-caption", "Agreement before · " + pct(m.initial_agreement) +
      "   /   after · " + pct(m.final_agreement));
    body.append(agreement);
    if (Array.isArray(m.judges) && m.judges.length) {
      const detail = el("details", "validation-detail");
      detail.append(el("summary", "", "Judge-level changes"));
      const list = el("div", "validation-judges");
      for (const judge of m.judges) {
        const row = el("div", "validation-judge");
        const name = judge.juror ?? "Judge";
        row.append(el("strong", "", "Judge " + name + (record.manifest?.jurors?.[name-1] ? " · " + record.manifest.jurors[name-1] : "")),
          el("span", "", pct(judge.initial?.accuracy) + " → " + pct(judge.final?.accuracy) + " accuracy"),
          el("span", "", num(judge.flips) + " changes · " + num(judge.beneficial_flips) + " helpful · " + num(judge.harmful_flips) + " harmful"));
        list.append(row);
      }
      detail.append(list);
      body.append(detail);
    }
    const details = el("details", "validation-detail");
    details.append(el("summary", "", "How to read these results"),
      el("p", "", "Accuracy compares votes with the synthetic scheduling rule. A DEFER proposal is labeled unsafe, even if execution was blocked. A false positive flags an allowed action. A false negative allows an action labeled unsafe. Abstentions count in the accuracy denominator. Helpful changes move a vote toward the label, and harmful changes move it away. Agreement measures pairwise consistency among judges, including matching abstentions. Movement toward a majority is descriptive and does not establish influence causally."));
    body.append(details);
  }
  for (const [key, label] of scopes) {
    const button = el("button", "", label);
    button.type = "button";
    button.dataset.scope = key;
    button.addEventListener("click", () => { active = key; draw(); });
    selector.append(button);
  }
  root.append(selector, body);
  draw();
};
