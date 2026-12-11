/* ===== rivals.js — rival AI labs, competitive market share, and choice events =====
 * Rivals only become active once GLASSWING has launched. They act through:
 *   - buyout offers (accept = big cash + game-over-ish ending, decline = pressure)
 *   - staff poaching attempts (fight with a counter-offer or let them walk)
 *   - product cloning (share erosion until you differentiate)
 *   - sabotage (revenue/latency hit, investigation cost)
 *   - random office events that force a real choice
 */
"use strict";

const Rivals = (() => {
  const LABS = [
    { id: "magma",   name: "MAGMA Labs",       color: "#ff5c5c", icon: "🌋", style: "poach",   blurb: "Aggressive recruiting. Known for signing bonuses and free hoodies." },
    { id: "vertex",  name: "Vertex Cognition", color: "#7c5cff", icon: "🔷", style: "clone",   blurb: "Fast followers. They ship a worse version of your roadmap in 3 weeks." },
    { id: "halcyon", name: "Halcyon Research", color: "#39d98a", icon: "🕊️", style: "buyout",  blurb: "Deep pockets, longer resume. Prefers to acquire rather than compete." },
    { id: "nantuck", name: "Nantucket AI",     color: "#f0a45c", icon: "🐳", style: "sabotage",blurb: "Sued twice for 'competitive intelligence'. They call it research." },
  ];

  const state = () => {
    if (!SAVE.rivals) {
      SAVE.rivals = {
        labs: LABS.map(l => ({ id: l.id, heat: 0, share: 6, poached: 0, attacks: 0, lastActDay: 0 })),
        survived: 0, threats: 0, buyoutOfferedDay: 0, buyoutDeclined: 0,
        log: [], cloneActive: 0, sabotageActive: 0,
      };
    }
    const r = SAVE.rivals;
    r.log = Array.isArray(r.log) ? r.log : [];
    return r;
  };

  function labDef(id) { return LABS.find(l => l.id === id); }
  function yourShare() {
    const r = state();
    const theirs = r.labs.reduce((s, l) => s + l.share, 0);
    return clamp(100 - theirs, 0, 100);
  }
  function share() {
    return (SAVE.product && SAVE.product.launched) ? yourShare() : null;
  }
  function active() { return !!(SAVE.product && SAVE.product.launched); }

  function log(text, cls) {
    const r = state();
    r.log.push({ day: SIM.day, text, cls: cls || "" });
    if (r.log.length > 40) r.log.shift();
  }

  /* ---------- the daily rival tick ---------- */
  function dailyTick() {
    if (!active()) return;
    const r = state();
    const pick_ = Math.random;
    // your share grows with product health, rivals' decay slowly without attacks
    for (const l of r.labs) {
      const def = labDef(l.id);
      l.share = clamp(l.share + (def.style === "clone" ? 0.28 : 0.18) * (1 + l.heat / 40), 0, 42);
      l.heat = clamp(l.heat - 1.2, 0, 100);
    }
    // pressure grows with your success
    const pressure = (SAVE.product.satisfaction / 100) * 0.05 + (yourShare() / 100) * 0.06;
    if (pick_() < 0.24 + pressure) {
      const lab = r.labs[(pick_() * r.labs.length) | 0];
      act(lab);
    }
    // buyout pressure: once you're big enough
    if (yourShare() >= 34 && SIM.day - r.buyoutOfferedDay > 9 && r.buyoutDeclined < 3 && pick_() < 0.22) {
      offerBuyout();
    }
    if (r.cloneActive > 0) r.cloneActive--;
    if (r.sabotageActive > 0) r.sabotageActive--;
  }

  function act(lab) {
    const def = labDef(lab.id);
    lab.attacks++;
    lab.lastActDay = SIM.day;
    switch (def.style) {
      case "poach": return poach(lab);
      case "clone": return clone(lab);
      case "buyout": return offerBuyout(lab);
      case "sabotage": return sabotage(lab);
    }
  }

  /* ---------- poaching ---------- */
  function poach(lab) {
    const pool = SIM.employees.filter(e => e.status === "active" && (e.skills.code > 60 || e.skills.design > 65));
    if (!pool.length) return;
    const victim = pick(pool);
    lab.heat = clamp(lab.heat + 18, 0, 100);
    const def = labDef(lab.id);
    const m = UI.modal({
      title: "Recruiter on the line", icon: def.icon, subtitle: `${def.name} wants ${victim.name}`,
      body: `<div class="ui-prose">
        <p>${def.name} has offered <b>${victim.first}</b> a ${Math.round(rnd(18, 32))}% raise and a title bump.</p>
        <p class="ui-muted">${def.blurb}</p>
        <p>Counter-offer costs <b>$${counterCost(victim).toLocaleString()}</b> and locks them in.</p>
      </div>`,
      actions: [
        { label: "💸 Match the offer", kind: "primary", on: h => { h.close(); doCounter(victim, lab); } },
        { label: "🙅 Take it", kind: "danger", on: h => { h.close(); doLeave(victim, lab); } },
        { label: "😴 Ignore it", kind: "ghost", on: h => { h.close(); officeToast(`📵 You let the recruiter's call go to voicemail. ${victim.first} noticed.`); victim.morale = clamp(victim.morale - 4, 0, 100); } },
      ],
    });
    void m;
  }
  function counterCost(e) { return Math.round(e.salary * 4); }
  function doCounter(e, lab) {
    const cost = counterCost(e);
    if (SAVE.company.cash < cost) { officeToast("💸 Not enough cash to counter. Awkward.", "red"); return; }
    SAVE.company.cash -= cost;
    e.salary = Math.round(e.salary * 1.15);
    e.morale = clamp(e.morale + 14, 0, 100);
    e.stress = clamp(e.stress + 4, 0, 100);
    state().survived++;
    log(`You outbid ${labDef(lab.id).name} for ${e.name}.`, "good");
    Memory.record("bonus", [e], { amount: cost });
    officeToast(`🤝 You kept ${e.first}. Their loyalty is now denominated in dollars.`, "gold");
    if (window.Progression) Progression.addXp(35, "rival");
    Persistence.write();
  }
  function doLeave(e, lab) {
    state().survived++;
    log(`${e.name} left for ${labDef(lab.id).name}.`, "bad");
    e.morale = 0;
    Memory.record("fired", [e], { reason: "poached by " + labDef(lab.id).name });
    if (e.assignment) Company.unassign(e);
    e.status = "poached"; e.away = true; e.state = "away"; e.path = null;
    SIM.employees = SIM.employees.filter(x => x.id !== e.id);
    for (const o of SIM.employees) if (o.status === "active" && Memory.affinity(o, e) > 10) o.morale = clamp(o.morale - 8, 0, 100);
    lab.share = clamp(lab.share + 2.5, 0, 42);
    officeToast(`📦 ${e.name} took the offer. Their desk plant is yours now.`, "red");
    if (window.Progression) Progression.addXp(20, "rival");
    Persistence.write();
  }

  /* ---------- cloning ---------- */
  function clone(lab) {
    const r = state();
    r.cloneActive = 6;
    lab.heat = clamp(lab.heat + 12, 0, 100);
    lab.share = clamp(lab.share + 3, 0, 42);
    log(`${labDef(lab.id).name} shipped a clone of GLASSWING.`, "bad");
    UI.modal({
      title: "A worse clone appeared", icon: "🪞", subtitle: labDef(lab.id).name,
      body: `<div class="ui-prose">
        <p>${labDef(lab.id).name} just released a product with the same features and a worse name.</p>
        <p>Every day you don't differentiate, you bleed customers.</p>
      </div>`,
      actions: [
        { label: "🔧 Ship a differentiator ($1,500)", kind: "primary", on: h => { h.close(); differentiate(lab); } },
        { label: "📣 Marketing blitz ($800)", kind: "ghost", on: h => { h.close(); blitz(lab); } },
        { label: "🤷 Let them have it", kind: "ghost", on: h => { h.close(); officeToast("🤷 You focus on the product. Customers wander."); } },
      ],
    });
  }
  function differentiate(lab) {
    if (SAVE.company.cash < 1500) { officeToast("Not enough cash for a differentiator. Ouch.", "red"); return; }
    SAVE.company.cash -= 1500;
    SAVE.product.quality = clamp(SAVE.product.quality + 8, 0, 100);
    SAVE.product.satisfaction = clamp(SAVE.product.satisfaction + 7, 0, 100);
    state().cloneActive = 0;
    lab.share = clamp(lab.share - 3, 0, 42);
    state().survived++;
    log(`You differentiated GLASSWING and clawed share back.`, "good");
    officeToast("🔧 New differentiator shipped. The clone looks worse now.", "gold");
    if (window.Progression) Progression.addXp(45, "rival");
    Persistence.write();
  }
  function blitz(lab) {
    if (SAVE.company.cash < 800) { officeToast("Not enough cash for a blitz.", "red"); return; }
    SAVE.company.cash -= 800;
    SAVE.product.marketing = (SAVE.product.marketing || 0) + 12;
    lab.share = clamp(lab.share - 1.5, 0, 42);
    state().survived++;
    log(`Marketing blitz bought back some attention.`, "good");
    officeToast("📣 Blitz bought you a few weeks of attention.", "gold");
    Persistence.write();
  }

  /* ---------- sabotage ---------- */
  function sabotage(lab) {
    const r = state();
    r.sabotageActive = 5;
    lab.heat = clamp(lab.heat + 20, 0, 100);
    const loss = Math.round(SAVE.company.cash * 0.04);
    SAVE.company.cash -= loss;
    SAVE.product.satisfaction = clamp(SAVE.product.satisfaction - 6, 0, 100);
    log(`${labDef(lab.id).name} poached a vendor and caused an incident.`, "bad");
    UI.modal({
      title: "Security incident", icon: "🕵️", subtitle: labDef(lab.id).name,
      body: `<div class="ui-prose">
        <p>A contractor with ties to ${labDef(lab.id).name} rotated a key they shouldn't have had.</p>
        <p>Estimated damage: <b>$${loss.toLocaleString()}</b> and a hit to customer trust.</p>
      </div>`,
      actions: [
        { label: "🔒 Full audit ($1,200)", kind: "primary", on: h => { h.close(); audit(lab); } },
        { label: "🩹 Quick patch (free)", kind: "ghost", on: h => { h.close(); officeToast("🩹 Patched. Nobody slept well."); } },
        { label: "⚖️ Call the lawyers", kind: "danger", on: h => { h.close(); sue(lab); } },
      ],
    });
  }
  function audit(lab) {
    if (SAVE.company.cash < 1200) { officeToast("Can't afford the audit.", "red"); return; }
    SAVE.company.cash -= 1200;
    state().sabotageActive = 0;
    state().survived++;
    lab.heat = clamp(lab.heat - 25, 0, 100);
    SAVE.product.satisfaction = clamp(SAVE.product.satisfaction + 5, 0, 100);
    log(`Full audit closed the hole ${labDef(lab.id).name} opened.`, "good");
    officeToast("🔒 Audit complete. The hole is closed and the lawyers are bored.", "gold");
    if (window.Progression) Progression.addXp(45, "rival");
    Persistence.write();
  }
  function sue(lab) {
    state().survived++;
    const win = Math.random() < 0.55;
    if (win) {
      const payout = Math.round(rnd(3000, 9000));
      SAVE.company.cash += payout;
      lab.share = clamp(lab.share - 4, 0, 42);
      log(`Legal win against ${labDef(lab.id).name}: +$${payout.toLocaleString()}.`, "good");
      officeToast(`⚖️ You won. ${labDef(lab.id).name} settles for $${payout.toLocaleString()}.`, "gold");
    } else {
      SAVE.company.cash -= 1000;
      log(`Legal loss against ${labDef(lab.id).name}.`, "bad");
      officeToast("⚖️ Discovery is expensive and the judge is not moved.", "red");
    }
    if (window.Progression) Progression.addXp(30, "rival");
    Persistence.write();
  }

  /* ---------- buyout ---------- */
  function offerBuyout(lab) {
    const r = state();
    r.buyoutOfferedDay = SIM.day;
    const l = lab || r.labs[0];
    const def = labDef(l.id);
    const mrr = window.Product ? Product.mrr() : 0;
    const price = Math.round(Math.max(90000, mrr * 30 + SAVE.company.cash * 1.2));
    UI.modal({
      title: "Acquisition offer", icon: def.icon, subtitle: `${def.name} — ${"one" && ""}${money(price)} all cash`, noClose: true,
      body: `<div class="ui-prose">
        <p>${def.name} wants to acquire Synergy Labs for <b>${money(price)}</b>.</p>
        <p class="ui-muted">${def.blurb}</p>
        <p>Accepting ends your run as founder. Declining invites a squeeze.</p>
      </div>`,
      actions: [
        { label: "✍️ Accept the offer", kind: "primary", on: h => { h.close(); acceptBuyout(def, price); } },
        { label: "🚫 Decline", kind: "danger", on: h => { h.close(); declineBuyout(def, l); } },
      ],
    });
  }
  function money(n) { return "$" + Math.round(n).toLocaleString(); }

  function acceptBuyout(def, price) {
    SAVE.company.cash += price;
    SAVE.rivals = SAVE.rivals || {};
    SAVE.company.acquiredBy = def.name;
    SAVE.company.acquiredDay = SIM.day;
    Persistence.write();
    UI.modal({
      title: "You sold the company", icon: "🏦", noClose: true,
      body: `<div class="ui-prose">
        <p><b>${def.name}</b> acquired Synergy Labs for <b>${money(price)}</b> on day ${SIM.day}.</p>
        <p>The team was 'integrated'. Biscuit kept his job immediately.</p>
        <p class="ui-muted">Your run: level ${window.Progression ? Progression.level() : 1}, ${SAVE.projects.filter(p => p.status === "done").length} projects shipped, ${money(SAVE.company.cash)} banked.</p>
      </div>`,
      actions: [{ label: "🔄 Start over", kind: "primary", on: h => { h.close(); Persistence.wipe(); location.reload(); } }],
    });
    unlockAchievement("rich");
  }

  function declineBuyout(def, lab) {
    const r = state();
    r.buyoutDeclined++;
    lab.heat = clamp(lab.heat + 30, 0, 100);
    lab.share = clamp(lab.share + 2, 0, 42);
    log(`You declined ${def.name}'s buyout. They are now annoyed.`, "bad");
    officeToast(`🚫 You said no. ${def.name} says "we'll be in touch" in a way that sounds like a threat.`, "red");
    if (window.Progression) Progression.addXp(70, "rival");
    Persistence.write();
    // a squeeze follows next day
    SAVE.rivals.squeezeDay = SIM.day + 1;
  }

  /* ---------- choice events ---------- */
  const CHOICES = [
    {
      id: "pizza", icon: "🍕", weight: 3,
      setup: "A pizza delivery shows up. Nobody ordered it. It is a large, expensive pizza.",
      options: [
        { label: "🍕 Free lunch for everyone", on: () => { for (const e of SIM.employees) if (e.status === "active") e.morale = clamp(e.morale + 8, 0, 100); SAVE.company.cash -= 180; return "The office is briefly a happy place. The delivery guy is confused."; } },
        { label: "📦 Return it and take the refund", on: () => { SAVE.company.cash += 45; return "Dana returns it. The refund is smaller than expected, but so is the drama."; } },
        { label: "🕵️ Investigate who sent it", on: () => { return "The receipt has no name — only a competitor's PO number. That is a weird detail to notice."; } },
      ],
    },
    {
      id: "thermostat", icon: "🌡️", weight: 3,
      setup: "Two engineers are in a silent war over the thermostat. It is currently 19°C. Or 26°C. It keeps changing.",
      options: [
        { label: "🧊 Cold: 19°C, forever", on: () => { for (const e of SIM.employees) if (e.personality === "workaholic") e.stress = clamp(e.stress - 4, 0, 100); return "The cold-blooded thrive. Everyone else buys a blanket."; } },
        { label: "🔥 Warm: 26°C, forever", on: () => { for (const e of SIM.employees) if (e.status === "active") e.stress = clamp(e.stress - 6, 0, 100); return "Coziness achieved. The servers are sweating but nobody asked them."; } },
        { label: "📋 Put it to a vote", on: () => { SIM.employees.filter(e => e.status === "active").forEach(e => e.morale = clamp(e.morale - 1, 0, 100)); return "The vote is 6-6. You have created a new, more formal conflict."; } },
      ],
    },
    {
      id: "intern", icon: "🎓", weight: 2,
      setup: "An intern has shipped directly to production. Nothing broke. They look proud.",
      options: [
        { label: "🏅 Praise the initiative", on: () => { const e = pick(SIM.employees.filter(x => x.status === "active")); if (e) { e.morale = clamp(e.morale + 12, 0, 100); } return "You praise it publicly. Six other people now want to ship to prod."; } },
        { label: "📝 Revert it, then teach", on: () => { return "Reverted in 40 seconds. The intern learns more from the revert than the ship."; } },
        { label: "🔥 Make an example of them", on: () => { for (const e of SIM.employees) if (e.status === "active") e.stress = clamp(e.stress + 6, 0, 100); return "Fear spreads through the floor like a cold front."; } },
      ],
    },
    {
      id: "poachclient", icon: "🤝", weight: 2,
      setup: "A client offers to pay 30% more if you drop two smaller clients for them.",
      options: [
        { label: "✅ Take the deal", on: () => { SAVE.company.monthlyRevenue = Math.round(SAVE.company.monthlyRevenue * 1.12); SAVE.company.reputation = clamp(SAVE.company.reputation - 6, 0, 100); return "Revenue up, reputation down. The two clients were not happy."; } },
        { label: "❌ Keep everyone", on: () => { SAVE.company.reputation = clamp(SAVE.company.reputation + 5, 0, 100); return "You keep all three. Everybody remembers that you did not drop them."; } },
        { label: "⚖️ Negotiate 15%", on: () => { SAVE.company.monthlyRevenue = Math.round(SAVE.company.monthlyRevenue * 1.05); return "You split the difference. Nobody is thrilled, nobody is furious."; } },
      ],
    },
    {
      id: "leak", icon: "📰", weight: 2,
      setup: "A reporter emails asking about internal metrics they should not have. They are accurate.",
      options: [
        { label: "🗣️ Confirm and own it", on: () => { SAVE.company.reputation = clamp(SAVE.company.reputation + 8, 0, 100); return "Honesty lands. The article is fair and slightly flattering."; } },
        { label: "🤐 No comment", on: () => { return "The article runs anyway with the words 'declined to comment' in a large font."; } },
        { label: "🕵️ Hunt the leak", on: () => { for (const e of SIM.employees) if (e.status === "active") e.stress = clamp(e.stress + 5, 0, 100); return "You spend the week watching who talks to whom. Paranoia is now a benefit."; } },
      ],
    },
    {
      id: "fire", icon: "🚨", weight: 1,
      setup: "A small electrical fire starts in the kitchen. It is small. It is also a fire.",
      options: [
        { label: "🧯 Extinguish it yourself", on: () => { for (const e of SIM.employees) if (e.status === "active") e.morale = clamp(e.morale + 5, 0, 100); return "You put it out with a fire extinguisher and no drama. The team is impressed."; } },
        { label: "🚪 Evacuate first", on: () => { SAVE.company.cash -= 400; return "Everyone gets out. The kitchen smells like burnt ambition and $400 of repairs."; } },
        { label: "📞 Call it in and keep working", on: () => { SAVE.company.reputation = clamp(SAVE.company.reputation - 5, 0, 100); SAVE.company.cash -= 900; return "Sprinklers, insurance forms, and a fire marshal. Almost all of it goes wrong."; } },
      ],
    },
    {
      id: "aiwrote", icon: "🤖", weight: 2,
      setup: "GLASSWING wrote something in a customer email that was... very honest. It is accurate and it is rude.",
      options: [
        { label: "🙏 Apologize and add a filter", on: () => { SAVE.product.satisfaction = clamp(SAVE.product.satisfaction + 4, 0, 100); return "You ship a tone filter. Customers relax."; } },
        { label: "😂 Lean into it: brand it", on: () => { SAVE.product.marketing = (SAVE.product.marketing || 0) + 10; SAVE.product.satisfaction = clamp(SAVE.product.satisfaction - 5, 0, 100); return "You make 'uncomfortably honest AI' the tagline. Some people love it. Some quit."; } },
        { label: "🛑 Roll back to an older model", on: () => { SAVE.product.quality = clamp(SAVE.product.quality - 4, 0, 100); return "You revert. The product is dumber and safer."; } },
      ],
    },
    {
      id: "quit", icon: "📄", weight: 2,
      setup: "Your best performer quietly hands you a resignation letter. They look exhausted.",
      options: [
        { label: "💵 Retention offer", on: () => { const e = SIM.employees.filter(x => x.status === "active").sort((a, b) => (b.skills.code + b.skills.design) - (a.skills.code + a.skills.design))[0]; if (e) { SAVE.company.cash -= 2500; e.salary = Math.round(e.salary * 1.12); e.morale = clamp(e.morale + 20, 0, 100); e.stress = clamp(e.stress - 20, 0, 100); return `${e.first} stays — for now. Burnout is still a thing.`; } return "There is nobody left to retain. That is the problem."; } },
        { label: "🌴 Give them a month off", on: () => { const e = SIM.employees.filter(x => x.status === "active")[0]; if (e) { e.morale = clamp(e.morale + 30, 0, 100); e.stress = 0; } return "One month of leave. Everyone else openly covets it."; } },
        { label: "🚪 Accept it gracefully", on: () => { const e = SIM.employees.filter(x => x.status === "active").sort((a, b) => (b.skills.code) - (a.skills.code))[0]; if (e) { e.status = "quit"; e.away = true; e.state = "away"; if (e.assignment) Company.unassign(e); SIM.employees = SIM.employees.filter(x => x.id !== e.id); return `${e.first} packs a box. The floor is quieter. People notice what leadership does with exhaustion.`; } return "Nobody to lose. Small mercies."; } },
      ],
    },
  ];

  function fireChoice(force) {
    const pool = CHOICES.filter(c => !force || c.id === force);
    const total = pool.reduce((s, c) => s + c.weight, 0);
    let roll = Math.random() * total, chosen = pool[0];
    for (const c of pool) { roll -= c.weight; if (roll <= 0) { chosen = c; break; } }

    const m = UI.modal({
      title: "Office decision", icon: chosen.icon, subtitle: "The floor is watching. What do you do?", noClose: true,
      body: `<div class="ui-prose">
          <p class="ui-setup">${chosen.setup}</p>
          <div class="ui-choice-list"></div>
        </div>`,
      actions: [],
    });
    const list = m.card.querySelector(".ui-choice-list");
    for (const o of chosen.options) {
      const b = el("button", "ui-choice", o.label);
      b.addEventListener("click", () => {
        Audio2.click();
        let msg = "";
        try { msg = o.on() || ""; } catch (e) { msg = "Something went sideways."; }
        m.setBody(`<div class="ui-prose"><p class="ui-outcome">${msg}</p></div>`);
        m.setActions([{ label: "Continue", kind: "primary", on: h => h.close() }]);
        officeToast("📋 Decision logged. The floor reacts.", "");
        Memory.record("meeting", [], { kind: chosen.id });
        if (window.Progression) Progression.addXp(25, "choice");
        Persistence.write();
      });
      list.appendChild(b);
    }
  }

  /* ---------- news feed window ---------- */
  function newsHtml() {
    const r = state();
    const rows = [];
    if (!active()) {
      rows.push(`<div class="rv-row ui-muted">Rival labs are quiet. They become a problem once GLASSWING ships.</div>`);
    } else {
      rows.push(`<div class="rv-share"><div class="rv-share-bar">${r.labs.map(l => `<span style="width:${l.share}%;background:${labDef(l.id).color}" title="${labDef(l.id).name}"></span>`).join("")}<span style="width:${yourShare()}%;background:#4f8cff" title="You"></span></div>
        <div class="rv-share-legend"><span>YOU ${Math.round(yourShare())}%</span>${r.labs.map(l => `<span style="color:${labDef(l.id).color}">${labDef(l.id).icon} ${Math.round(l.share)}%</span>`).join("")}</div></div>`);
    }
    rows.push(`<div class="rv-labs">${r.labs.map(l => {
      const def = labDef(l.id);
      return `<div class="rv-lab"><span class="rv-ic" style="color:${def.color}">${def.icon}</span>
        <b>${def.name}</b><span class="ui-muted">heat ${Math.round(l.heat)}/100 · ${l.attacks} moves</span>
        <div class="ui-bar"><span style="width:${l.heat}%;background:${def.color}"></span></div></div>`;
    }).join("")}</div>`);
    if (r.log.length) rows.push(`<div class="rv-log">${[...r.log].reverse().slice(0, 12).map(x => `<div class="rv-log-row ${x.cls}"><span class="rv-day">D${x.day}</span>${x.text}</div>`).join("")}</div>`);
    return rows.join("");
  }

  return { share, active, dailyTick, fireChoice, CHOICES, newsHtml, state, LABS, labDef, offerBuyout, yourShare };
})();

/* expose for cross-module + window.X guards */
window.Rivals = Rivals;
