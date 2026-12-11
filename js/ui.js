/* ===== ui.js — shared modal/dialog layer, HUD chrome, small widgets ===== */
"use strict";

const UI = (() => {
  let layer = null;

  function ensureLayer() {
    if (layer && document.body.contains(layer)) return layer;
    layer = el("div", "ui-layer");
    document.body.appendChild(layer);
    return layer;
  }

  /* ---------- modal ----------
   * opts: {title, icon, body(html), actions:[{label,kind,on}], wide, noClose, onClose, tabs}
   */
  function modal(opts) {
    const root = ensureLayer();
    const wrap = el("div", "ui-backdrop");
    const card = el("div", "ui-card" + (opts.wide ? " wide" : "") + (opts.small ? " small" : ""));

    let closed = false;
    const handle = {
      close() {
        if (closed) return;
        closed = true;
        wrap.classList.add("closing");
        setTimeout(() => { wrap.remove(); if (!root.children.length) root.style.pointerEvents = "none"; }, 150);
        if (opts.onClose) opts.onClose();
      },
      get card() { return card; },
      body: null,
      setBody(html) { if (handle.body) handle.body.innerHTML = html; },
      setActions(list) { if (handle.actionsRow) renderActions(list); },
    };
    handle.actionsRow = null;

    const head = el("div", "ui-card-head");
    head.innerHTML = `<div class="ui-card-title">${opts.icon ? `<span class="ui-ic">${opts.icon}</span>` : ""}${opts.title || ""}</div>`;
    if (!opts.noClose) {
      const x = el("button", "ui-x", "✕");
      x.addEventListener("click", () => handle.close());
      head.appendChild(x);
    }
    card.appendChild(head);

    if (opts.subtitle) card.appendChild(el("div", "ui-subtitle", opts.subtitle));

    handle.body = el("div", "ui-card-body");
    handle.body.innerHTML = opts.body || "";
    card.appendChild(handle.body);

    handle.actionsRow = el("div", "ui-card-actions");
    card.appendChild(handle.actionsRow);

    function renderActions(list) {
      handle.actionsRow.innerHTML = "";
      if (!list || !list.length) { handle.actionsRow.style.display = "none"; return; }
      handle.actionsRow.style.display = "";
      for (const a of list) {
        const b = el("button", "ui-btn " + (a.kind || ""), a.label);
        b.addEventListener("click", () => { Audio2.click(); a.on && a.on(handle); });
        handle.actionsRow.appendChild(b);
      }
    }
    renderActions(opts.actions);

    wrap.appendChild(card);
    root.appendChild(wrap);
    root.style.pointerEvents = "auto";
    Audio2.pop();

    if (!opts.noClose) {
      wrap.addEventListener("mousedown", e => { if (e.target === wrap) handle.close(); });
      const esc = e => { if (e.key === "Escape") { document.removeEventListener("keydown", esc); handle.close(); } };
      document.addEventListener("keydown", esc);
    }
    return handle;
  }

  function confirm(title, text, opts) {
    return new Promise(resolve => {
      const m = modal(Object.assign({
        title, icon: "⚠️", body: `<div class="ui-prose">${text}</div>`,
        actions: [
          { label: (opts && opts.cancel) || "Cancel", kind: "ghost", on: h => { h.close(); resolve(false); } },
          { label: (opts && opts.ok) || "Confirm", kind: (opts && opts.danger) ? "danger" : "primary", on: h => { h.close(); resolve(true); } },
        ],
        onClose: () => resolve(false),
      }, {}));
      return m;
    });
  }

  function toast(msg, cls) { officeToast(msg, cls); }

  /* ---------- HUD ---------- */
  let hudEl = null;
  function buildHud() {
    if (hudEl) return hudEl;
    hudEl = el("div", "statbar");
    hudEl.innerHTML = `
      <div class="sb-group sb-cash" title="Company cash">
        <span class="sb-label">CASH</span><span class="sb-value" id="sb-cash">$0</span>
      </div>
      <div class="sb-group sb-rep" title="Reputation">
        <span class="sb-label">REP</span><span class="sb-value" id="sb-rep">0</span>
      </div>
      <div class="sb-group sb-level" title="Company level — earn XP from everything you do">
        <span class="sb-label">LVL</span><span class="sb-value" id="sb-lvl">1</span>
        <span class="sb-xp"><span class="sb-xp-fill" id="sb-xp"></span></span>
      </div>
      <div class="sb-group sb-share hidden" id="sb-share-g" title="Market share vs rival labs">
        <span class="sb-label">SHARE</span><span class="sb-value" id="sb-share">0%</span>
      </div>
      <div class="sb-spacer"></div>
      <div class="sb-group sb-goal" id="sb-goal" title="Active objective">
        <span class="sb-label">GOAL</span><span class="sb-value" id="sb-goal-text">—</span>
      </div>`;
    document.body.appendChild(hudEl);
    return hudEl;
  }

  function updateHud() {
    if (!hudEl) return;
    const c = SAVE.company;
    setTxt("#sb-cash", "$" + Math.round(c.cash).toLocaleString());
    setTxt("#sb-rep", Math.round(c.reputation));
    const lvl = window.Progression ? Progression.level() : 1;
    const pct = window.Progression ? Progression.xpProgress() : 0;
    setTxt("#sb-lvl", lvl);
    const bar = $("#sb-xp");
    if (bar) bar.style.width = Math.round(pct * 100) + "%";
    const share = window.Rivals ? Rivals.share() : null;
    const g = $("#sb-share-g");
    if (g && share != null) { g.classList.remove("hidden"); setTxt("#sb-share", Math.round(share) + "%"); }
    if (window.Progression) {
      const goal = Progression.currentGoal();
      setTxt("#sb-goal-text", goal ? goal.title : "—");
      const ge = $("#sb-goal");
      if (ge) ge.classList.toggle("done", !!(goal && goal.done));
    }
  }
  function setTxt(sel, v) { const e = $(sel); if (e && e.textContent !== String(v)) e.textContent = v; }

  /* ---------- small widgets ---------- */
  function bar(pct, color) {
    return `<span class="ui-bar"><span style="width:${clamp(pct, 0, 100)}%;background:${color || "#4f8cff"}"></span></span>`;
  }
  function stat(label, value, color) {
    return `<div class="ui-stat"><span class="ui-stat-l">${label}</span><span class="ui-stat-v" style="${color ? "color:" + color : ""}">${value}</span></div>`;
  }
  function pill(text, kind) { return `<span class="ui-pill ${kind || ""}">${text}</span>`; }

  return { modal, confirm, toast, buildHud, updateHud, bar, stat, pill, get layer() { return ensureLayer(); } };
})();

/* expose for cross-module + window.X guards */
window.UI = UI;
