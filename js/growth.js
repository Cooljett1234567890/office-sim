/* ===== growth.js — the Objectives & Perks panel plus the achievements browser ===== */
"use strict";

const GrowthPanel = (() => {
  let openModal = null;

  function open(tab) {
    if (openModal) { openModal.close(); openModal = null; }
    let cur = tab || "objectives";
    const m = UI.modal({
      title: "Objectives & Progress", icon: "⭐", wide: true, noClose: true,
      body: `<div class="gp">
          <div class="gp-tabs"></div>
          <div class="gp-body"></div>
          <div class="gp-foot"></div>
        </div>`,
    });
    openModal = m;
    m.card.querySelector(".ui-card-head .ui-x") || null;
    const tabsEl = m.card.querySelector(".gp-tabs");
    const bodyEl = m.card.querySelector(".gp-body");
    const footEl = m.card.querySelector(".gp-foot");

    const TABS = [["objectives", "🎯 Objectives"], ["perks", "🌟 Perks"], ["achievements", "🏆 Achievements"], ["rivals", "🦈 Competitors"]];

    function renderTabs() {
      tabsEl.innerHTML = "";
      for (const [id, label] of TABS) {
        const b = el("button", "gp-tab" + (id === cur ? " active" : ""), label);
        b.addEventListener("click", () => { cur = id; renderTabs(); renderBody(); Audio2.click(); });
        tabsEl.appendChild(b);
      }
    }

    function renderBody() {
      bodyEl.innerHTML = "";
      if (cur === "objectives") return objectives();
      if (cur === "perks") return perks();
      if (cur === "achievements") return achievements();
      if (cur === "rivals") return rivals();
    }

    function objectives() {
      const p = Progression.ensure();
      const lvl = Progression.level();
      const into = p.xp - (lvl - 1) * 220;
      bodyEl.appendChild(el("div", "gp-lvlcard", `
        <div class="gp-lvl-badge">LVL ${lvl}</div>
        <div class="gp-lvl-info">
          <div class="gp-lvl-label">${Math.round(into)} / 220 XP to level ${lvl + 1}</div>
          <div class="ui-bar big"><span style="width:${Math.round(Progression.xpProgress() * 100)}%;background:linear-gradient(90deg,#4f8cff,#7c5cff)"></span></div>
          <div class="gp-lvl-sub">${Progression.perkPoints()} unspent perk point${Progression.perkPoints() === 1 ? "" : "s"}</div>
        </div>`));

      bodyEl.appendChild(el("h3", "gp-h", "The plan"));
      Progression.GOALS.forEach((g, i) => {
        const done = p.claimed.includes(g.id);
        const isNext = i === p.goalIdx;
        const row = el("div", "gp-goal" + (done ? " done" : isNext ? " next" : " locked"));
        row.innerHTML = `
          <div class="gp-goal-ic">${done ? "✅" : g.icon}</div>
          <div class="gp-goal-main">
            <div class="gp-goal-title">${g.title} ${done ? '<span class="ui-pill good">done</span>' : isNext ? '<span class="ui-pill">next</span>' : ""}</div>
            <div class="gp-goal-desc">${g.desc}</div>
          </div>
          <div class="gp-goal-xp">+${g.xp} XP</div>`;
        bodyEl.appendChild(row);
      });
      if (window.Rivals && Rivals.active()) {
        bodyEl.appendChild(el("h3", "gp-h", "Rival labs on the board"));
        bodyEl.appendChild(el("div", "gp-prose", Rivals.newsHtml()));
      }
    }

    function perks() {
      const pts = Progression.perkPoints();
      bodyEl.appendChild(el("div", "gp-h-row", `<h3 class="gp-h">Perks</h3><span class="gp-pts">${pts} point${pts === 1 ? "" : "s"} available</span>`));
      bodyEl.appendChild(el("div", "gp-muted", "Spend points earned from levels. Perks are permanent for this company."));
      const grid = el("div", "gp-perk-grid");
      for (const perk of Progression.PERKS) {
        const owned = Progression.hasPerk(perk.id);
        const can = !owned && pts >= perk.cost;
        const card = el("div", "gp-perk" + (owned ? " owned" : can ? " can" : " locked"));
        card.innerHTML = `
          <div class="gp-perk-ic">${perk.icon}</div>
          <div class="gp-perk-name">${perk.name}</div>
          <div class="gp-perk-desc">${perk.desc}</div>
          <div class="gp-perk-cost">${owned ? '<span class="ui-pill good">owned</span>' : `${perk.cost} pt${perk.cost === 1 ? "" : "s"}`}</div>`;
        if (!owned) {
          const b = el("button", "ui-btn " + (can ? "primary" : "ghost"), can ? "Unlock" : "Locked");
          b.disabled = !can;
          b.addEventListener("click", () => {
            if (Progression.buyPerk(perk.id)) { Audio2.chime(); officeToast(`🌟 Perk unlocked — ${perk.name}`, "gold"); renderBody(); }
          });
          card.appendChild(b);
        }
        grid.appendChild(card);
      }
      bodyEl.appendChild(grid);
    }

    function achievements() {
      const got = SAVE.achievements;
      bodyEl.appendChild(el("div", "gp-h-row", `<h3 class="gp-h">Achievements</h3><span class="gp-pts">${got.length}/${ACHIEVEMENTS.length}</span>`));
      const grid = el("div", "gp-ach-grid");
      for (const a of ACHIEVEMENTS) {
        const has = got.includes(a.id);
        const row = el("div", "gp-ach" + (has ? " got" : ""));
        row.innerHTML = `<span class="gp-ach-ic">${has ? a.icon : "🔒"}</span>
          <span class="gp-ach-main"><b>${a.name}</b><span class="gp-ach-desc">${a.desc}</span></span>`;
        grid.appendChild(row);
      }
      bodyEl.appendChild(grid);
    }

    function rivals() {
      if (!window.Rivals) { bodyEl.appendChild(el("div", "gp-muted", "Rival labs are not tracked in this build.")); return; }
      bodyEl.appendChild(el("div", "gp-prose", Rivals.newsHtml()));
      if (Rivals.active()) {
        const b = el("button", "ui-btn ghost", "📋 Check the news feed");
        b.addEventListener("click", () => { m.close(); openModal = null; });
        bodyEl.appendChild(b);
      }
    }

    footEl.innerHTML = "";
    const close = el("button", "ui-btn ghost", "✕ Close");
    close.addEventListener("click", () => { m.close(); openModal = null; });
    footEl.appendChild(close);

    renderTabs(); renderBody();
    m.onClose && m.onClose();
    // ensure the modal's own close button also clears our handle
    const x = m.card.querySelector(".ui-x");
    if (x) x.addEventListener("click", () => { openModal = null; });
  }

  return { open };
})();

/* expose for cross-module + window.X guards */
window.GrowthPanel = GrowthPanel;
