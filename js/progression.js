/* ===== progression.js — XP, company levels, perks, and the objective chain =====
 * Everything routes through SAVE.progress = { xp, level, perks:[], claimed:[], goalIdx }
 */
"use strict";

const Progression = (() => {
  const PER_LEVEL = 220;

  function ensure() {
    if (!SAVE.progress) SAVE.progress = { xp: 0, level: 1, perks: [], claimed: [], goalIdx: 0, streak: 0 };
    const p = SAVE.progress;
    p.perks = Array.isArray(p.perks) ? p.perks : [];
    p.claimed = Array.isArray(p.claimed) ? p.claimed : [];
    p.xp = p.xp || 0; p.level = p.level || 1; p.goalIdx = p.goalIdx || 0;
    p.streak = p.streak || 0;
    return p;
  }

  function level() { return ensure().level; }
  function xpProgress() {
    const p = ensure();
    const into = p.xp - (p.level - 1) * PER_LEVEL;
    return clamp(into / PER_LEVEL, 0, 1);
  }
  function addXp(n, why) {
    if (!n) return;
    const p = ensure();
    p.xp += n;
    let leveled = false;
    while (p.xp >= p.level * PER_LEVEL) { p.level++; leveled = true; }
    if (leveled) {
      officeToast(`⭐ Company level ${p.level}! The team is quietly thrilled.`, "gold");
      Audio2.chime();
      if (window.UI) UI.toast(`+1 perk slot available in SynergyHQ → Perks`, "gold");
      Persistence.markDirty();
    }
    if (why === "goal") Persistence.markDirty();
  }

  /* ---------- perks ---------- */
  const PERKS = [
    { id: "coffee",   icon: "☕", name: "Office Espresso Bar",  cost: 1, desc: "Coffee breaks restore an extra 6 morale for everyone.", once: true },
    { id: "recruit",  icon: "🧲", name: "Referral Bonus",       cost: 2, desc: "Hiring costs $400 less and candidates arrive with better skills.", once: true },
    { id: "flow",     icon: "🌊", name: "Deep Work Blocks",     cost: 2, desc: "All active projects gain +12% daily work progress.", once: true },
    { id: "hype",     icon: "📣", name: "Hype Machine",         cost: 3, desc: "GLASSWING adoption grows 25% faster.", once: true },
    { id: "retention",icon: "🧷", name: "Retention Package",    cost: 3, desc: "Stress rises 30% slower and morale decays 50% slower.", once: true },
    { id: "sharpeye", icon: "🎯", name: "Quality Gate",         cost: 4, desc: "Projects ship at +6 quality, nudging every grade up.", once: true },
    { id: "term",     icon: "🚪", name: "Flexible Contracting", cost: 4, desc: "Firing costs nothing and only half the morale damage.", once: true },
    { id: "rivalsense", icon: "🕵️", name: "Competitive Intel", cost: 5, desc: "Rival moves are telegraphed a day early in the news feed.", once: true },
  ];
  function perkPoints() { const p = ensure(); return Math.max(0, (p.level - 1) - p.perks.length); }
  function hasPerk(id) { return ensure().perks.includes(id); }
  function buyPerk(id) {
    const perk = PERKS.find(x => x.id === id);
    if (!perk || hasPerk(id)) return false;
    if (perkPoints() < perk.cost) return false;
    const p = ensure();
    for (let i = 0; i < perk.cost; i++) p.perks.push(id + "#" + i);
    SAVE.perkEffects = SAVE.perkEffects || {};
    SAVE.perkEffects[id] = true;
    Persistence.write();
    return true;
  }

  /* ---------- goal chain ---------- */
  const GOALS = [
    { id: "g1", icon: "🚪", title: "Walk the floor", desc: "Stand up from your desk and press E near one of your employees.", xp: 40,
      done: () => SIM.employees.some(e => e.status === "active" && e.metOnce) },
    { id: "g2", icon: "📊", title: "Open SynergyHQ", desc: "Use your own monitor (right side of the office) to open SynergyHQ.", xp: 40,
      done: () => (SAVE.stats && SAVE.stats.mgmtOpened) > 0 },
    { id: "g3", icon: "🛰️", title: "Ship the flagship", desc: "Complete the GLASSWING v1.0 project.", xp: 120,
      done: () => SAVE.projects.some(p => p.bpId === "glasswing10" && p.status === "done") },
    { id: "g4", icon: "🚀", title: "Go to market", desc: "Launch GLASSWING from the SynergyHQ → GLASSWING tab.", xp: 150,
      done: () => !!(SAVE.product && SAVE.product.launched) },
    { id: "g5", icon: "💰", title: "Recurring revenue", desc: "Reach $8,000/mo in GLASSWING MRR.", xp: 150,
      done: () => window.Product && Product.mrr() >= 8000 },
    { id: "g6", icon: "🕹️", title: "Blow off steam", desc: "Play any game in the Arcade Corner.", xp: 60,
      done: () => (SAVE.arcade && SAVE.arcade.plays > 0) },
    { id: "g7", icon: "🦅", title: "Survive a rival", desc: "Weather a rival AI lab's move against you.", xp: 200,
      done: () => (SAVE.rivals && SAVE.rivals.survived > 0) },
    { id: "g8", icon: "🏆", title: "Market leader", desc: "Hold 45% market share against the rival labs.", xp: 300,
      done: () => window.Rivals && Rivals.share() >= 45 },
  ];

  function currentGoal() {
    const p = ensure();
    for (let i = p.goalIdx; i < GOALS.length; i++) {
      const g = GOALS[i];
      const done = g.done();
      if (!done) return Object.assign({}, g, { done: false, idx: i });
    }
    return null;
  }
  function checkGoals() {
    const p = ensure();
    let advanced = false;
    for (let i = p.goalIdx; i < GOALS.length; i++) {
      const g = GOALS[i];
      if (!g.done()) break;
      if (!p.claimed.includes(g.id)) {
        p.claimed.push(g.id);
        addXp(g.xp, "goal");
        officeToast(`${g.icon} Objective complete — <b>${g.title}</b> (+${g.xp} XP)`, "gold");
        Audio2.chime();
      }
      p.goalIdx = i + 1;
      advanced = true;
    }
    if (advanced) Persistence.markDirty();
  }

  /* ---------- tick ---------- */
  let acc = 0;
  function update(dt) {
    acc += dt;
    if (acc < 0.5) return;
    acc = 0;
    checkGoals();
    if (window.UI && UI.updateHud) UI.updateHud();
  }

  function init() {
    ensure();
    if (!SAVE.stats) SAVE.stats = {};
    if (window.UI) { UI.buildHud(); UI.updateHud(); }
  }

  return { init, update, addXp, level, xpProgress, currentGoal, checkGoals, PERKS, perkPoints, hasPerk, buyPerk, GOALS, ensure };
})();

/* expose for cross-module + window.X guards */
window.Progression = Progression;
