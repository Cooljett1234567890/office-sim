/* ===== ai.js — bring-your-own-key AI for living NPC chat + in-game email =====
 * Fits the existing pattern: a self-contained IIFE exposed as window.AI.
 *
 * Design:
 *  - Config (provider/model/baseUrl/key/frequency) lives in ITS OWN localStorage
 *    key (synergy.ai.v1), never inside SAVE, so a key can never end up in an
 *    exported save file or the repo.
 *  - We batch: one request every ~chatMinSec seconds (or when the queue runs
 *    low) asks for ~20 chat lines; one every ~emailMinSec asks for ~6 emails.
 *    Lines/emails are queued and dripped into the existing chat + mail UIs.
 *  - Single in-flight guard, exponential backoff on any error.
 *  - No key / disabled / offline / backing off → we stay silent and the
 *    existing canned GOSSIP_LINES / chatSeed / hrEmails keep the office alive.
 */
"use strict";

const AI = (() => {
  const LS_KEY = "synergy.ai.v1";

  const PRESETS = {
    groq:       { label: "Groq (recommended, free)", baseUrl: "https://api.groq.com/openai/v1",                 model: "openai/gpt-oss-20b",          keyUrl: "https://console.groq.com/keys" },
    gemini:     { label: "Google Gemini",            baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/", model: "gemini-3.5-flash-lite",     keyUrl: "https://aistudio.google.com/app/apikey" },
    openrouter: { label: "OpenRouter",               baseUrl: "https://openrouter.ai/api/v1",                   model: "meta-llama/llama-3.1-8b-instruct", keyUrl: "https://openrouter.ai/keys" },
    custom:     { label: "Custom (OpenAI-compatible)", baseUrl: "",                                             model: "",                              keyUrl: "" },
  };

  const DEFAULTS = {
    version: 1,
    enabled: true,
    provider: "groq",
    baseUrl: PRESETS.groq.baseUrl,
    model: PRESETS.groq.model,
    key: "",
    skippedSetup: false,
    chatMinSec: 90,     // how often we ask for a fresh batch of chat lines
    emailMinSec: 150,   // how often we ask for a fresh batch of emails
  };

  let cfg = null;
  let chatQueue = [];      // [{speaker, text}]
  let emailQueue = [];     // [{from, subject, body}]
  let recentChat = [];     // last N lines, for prompt context
  let recentSubjects = []; // de-dupe email subjects
  let pendingPlayer = null; // {channel, who, text} — player message awaiting a reply
  let busy = false;         // single in-flight guard (chat + email share it)
  let lastChatAt = 0;
  let lastEmailAt = 0;
  let nextDripAt = 0;
  let nextEmailDripAt = 0;
  let backoffUntil = 0;
  let lastLineAt = 0;      // when AI last produced a chat line (0 = never this session)
  let lastError = "";      // last failure, shown in Settings so a broken key is debuggable
  let backoffLevel = 0;
  let started = false;

  /* ---------- config ---------- */
  function load() {
    let raw = null;
    try { raw = localStorage.getItem(LS_KEY); } catch (e) {}
    let parsed = {};
    if (raw) { try { parsed = JSON.parse(raw) || {}; } catch (e) { parsed = {}; } }
    cfg = Object.assign({}, DEFAULTS, parsed);
    cfg.key = cleanKey(cfg.key);
    // migrate older/blank provider → keep fields coherent
    if (!PRESETS[cfg.provider]) cfg.provider = "groq";
    chatQueue = Array.isArray(parsed.chatQueue) ? parsed.chatQueue.filter(validChat) : [];
    emailQueue = Array.isArray(parsed.emailQueue) ? parsed.emailQueue.filter(validEmail) : [];
    recentChat = Array.isArray(parsed.recentChat) ? parsed.recentChat.slice(-40) : [];
    recentSubjects = Array.isArray(parsed.recentSubjects) ? parsed.recentSubjects.slice(-40) : [];
    lastChatAt = parsed.lastChatAt || 0;
    lastEmailAt = parsed.lastEmailAt || 0;
    backoffLevel = parsed.backoffLevel || 0;
    backoffUntil = parsed.backoffUntil || 0;
    lastError = parsed.lastError || "";
    lastLineAt = parsed.lastLineAt || 0;
  }

  function persist() {
    if (!cfg) return;
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({
        version: 1, enabled: cfg.enabled, provider: cfg.provider,
        baseUrl: cfg.baseUrl, model: cfg.model, key: cfg.key,
        skippedSetup: cfg.skippedSetup, chatMinSec: cfg.chatMinSec, emailMinSec: cfg.emailMinSec,
        chatQueue: chatQueue.slice(0, 60), emailQueue: emailQueue.slice(0, 30),
        recentChat: recentChat.slice(-40), recentSubjects: recentSubjects.slice(-40),
        lastChatAt, lastEmailAt, backoffLevel, backoffUntil, lastError, lastLineAt,
      }));
    } catch (e) { /* quota — never fatal */ }
  }

  /* people paste keys with a Bearer prefix, quotes, or a stray newline */
  function cleanKey(v) {
    return String(v || "")
      .replace(/[\s\u00a0]+/g, "")
      .replace(/^bearer/i, "")
      .replace(/^["']|["']$/g, "");
  }

  function hasKey() { return !!(cfg && cfg.key && cfg.key.trim()); }
  function isEnabled() { return !!(cfg && cfg.enabled && hasKey()); }
  function hasQueued() { return chatQueue.length > 0 || emailQueue.length > 0; }
  /* Live = actually producing. A key that is enabled but failing, backing off, or
     not yet warmed up must NOT suppress the canned office chatter. */
  function isLive() {
    if (!isEnabled() || inBackoff()) return false;
    return chatQueue.length > 0 || (lastLineAt > 0 && Date.now() - lastLineAt < 120000);
  }
  function config() { return cfg; }

  /* ---------- validators ---------- */
  // a missing/unknown speaker is fine: fetchChatBatch falls back to a real employee
  function validChat(o) { return o && typeof o.text === "string" && o.text.trim(); }
  function validEmail(o) { return o && typeof o.from === "string" && typeof o.subject === "string" && typeof o.body === "string" && o.body.trim(); }

  /* ---------- game context for the prompt ---------- */
  function employeeList() {
    try {
      const list = (SIM.employees || []).filter(e => e.status !== "fired");
      if (list.length) return list;
    } catch (e) {}
    return [];
  }

  function buildContext() {
    const lines = [];
    try {
      const c = SAVE.company || {};
      const day = SIM.day || 1;
      const mins = SIM.minutes || 480;
      const hour = Math.floor(mins / 60) % 24;
      const part = hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening";
      lines.push(`Time: Day ${day}, ${fmtTime(mins)} (${part})`);
      lines.push(`Company cash: $${Math.round(c.cash || 0).toLocaleString()}; reputation ${Math.round(c.reputation || 0)}`);
      const emps = employeeList();
      if (emps.length) {
        const avgMorale = Math.round(emps.reduce((a, e) => a + (e.morale || 0), 0) / emps.length);
        lines.push(`Morale avg: ${avgMorale}/100, ${emps.length} employees`);
        lines.push("Cast: " + emps.slice(0, 14).map(e => `${e.name} (${e.role}, ${e.personality})`).join("; "));
      }
      if (window.Progression && Progression.level) lines.push(`Company level: ${Progression.level()}`);
      if (window.Progression && Progression.currentGoal) {
        const g = Progression.currentGoal();
        if (g) lines.push(`Active objective: ${g.title}`);
      }
      if (window.Rivals && Rivals.active && Rivals.active()) {
        let shareTxt = "";
        try { shareTxt = ` — our market share ${Math.round(Rivals.share())}%`; } catch (e) {}
        lines.push(`Rival AI labs are active${shareTxt} (poaching, cloning, buyouts)`);
      } else {
        lines.push("GLASSWING has not launched yet; no rival labs on the market");
      }
      if (SAVE.product && SAVE.product.launched) {
        lines.push(`GLASSWING is live — ${Math.round(SAVE.product.customers || 0)} customers, satisfaction ${Math.round(SAVE.product.satisfaction || 0)}%`);
      }
      // a couple of recent events if the shape is friendly
      const ev = (SAVE.events || []).slice(-3);
      const evTxt = ev.map(e => e && (e.text || e.summary || e.kind)).filter(Boolean);
      if (evTxt.length) lines.push("Recent office happenings: " + evTxt.join(" · "));
    } catch (e) { /* context is best-effort */ }
    return lines.join("\n");
  }

  function isReasoningModel() {
    const m = String(cfg.model || "").toLowerCase();
    return cfg.provider === "groq" && /gpt-oss|qwen|deepseek-r|kimi/.test(m);
  }

  /* ---------- transport (OpenAI-compatible chat completions) ---------- */
  async function complete(messages, maxTokens, temperature) {
    const base = (cfg.baseUrl || "").trim().replace(/\/+$/, "");
    if (!base) throw new Error("No base URL configured");
    if (!cfg.model) throw new Error("No model configured");
    const url = base.endsWith("/chat/completions") ? base : base + "/chat/completions";
    const headers = { "Content-Type": "application/json", "Authorization": "Bearer " + cfg.key.trim() };
    if (cfg.provider === "openrouter") {
      headers["HTTP-Referer"] = "https://synergy.labs";
      headers["X-Title"] = "Synergy Labs";
    }
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: cfg.model,
        messages,
        max_tokens: maxTokens,
        temperature: temperature == null ? 1.0 : temperature,
        // gpt-oss and friends spend the token budget thinking and can answer with
        // an empty string; low effort leaves room for the actual text
        ...(isReasoningModel() ? { reasoning_effort: "low" } : {}),
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      // surface the provider's own words: "User not found.", "Insufficient credits", …
      let detail = "";
      try {
        const j = JSON.parse(txt);
        detail = (j && j.error && (j.error.message || j.error.type)) || (j && j.message) || "";
      } catch (e) { detail = txt; }
      const err = new Error("HTTP " + res.status + (detail ? " — " + String(detail).slice(0, 160) : ""));
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    const msg = data && data.choices && data.choices[0] && data.choices[0].message;
    let content = msg ? msg.content : "";
    if (Array.isArray(content)) content = content.map(c => (c && (c.text || c.content)) || "").join("");
    content = typeof content === "string" ? content : "";
    // reasoning models often leave content empty and put everything in `reasoning`
    if (!content.trim() && msg && typeof msg.reasoning === "string") return msg.reasoning;
    return content;
  }

  function parseJSONArray(text) {
    if (!text) return [];
    let t = String(text).trim();
    t = t.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
    const s = t.indexOf("["), e = t.lastIndexOf("]");
    if (s === -1 || e === -1 || e < s) return [];
    const body = t.slice(s, e + 1);
    let arr;
    try { arr = JSON.parse(body); } catch (err) { arr = null; }
    if (Array.isArray(arr)) return arr;
    // a cut-off reply still carries usable objects — pull them out one by one
    const out = [];
    const re = /\{[^{}]*\}/g;
    let m;
    while ((m = re.exec(body))) {
      try { out.push(JSON.parse(m[0])); } catch (e) { /* skip the mangled one */ }
    }
    return out;
  }

  /* ---------- error / backoff handling ---------- */
  function fail(err) {
    backoffLevel = Math.min(backoffLevel + 1, 4);
    const delays = [60, 120, 300, 600]; // seconds
    const secs = delays[Math.min(backoffLevel - 1, delays.length - 1)];
    backoffUntil = Date.now() + secs * 1000;
    lastError = (err && err.message) || String(err || "request failed");
    persist();
  }
  function succeed() { backoffLevel = 0; backoffUntil = 0; lastError = ""; }
  /* a changed key/provider/model deserves an immediate retry, not the rest of the backoff */
  function resetAttempts() {
    backoffLevel = 0; backoffUntil = 0; lastError = "";
    lastChatAt = 0; lastEmailAt = 0;
  }
  function inBackoff() { return Date.now() < backoffUntil; }

  /* ---------- chat batch ---------- */
  async function fetchChatBatch() {
    if (busy || !isEnabled()) return;
    busy = true;
    const emps = employeeList();
    const names = emps.map(e => e.name);
    const ctx = buildContext();
    const recent = recentChat.slice(-10).map(l => `${l.speaker}: ${l.text}`).join("\n") || "(nothing yet)";
    const playerLine = pendingPlayer
      ? `\nThe player just said in #${pendingPlayer.channel}: "${pendingPlayer.text}" — have at least one NPC reply to them by name and react to what they said.`
      : "";
    const sys = "You are the writers' room for 'Synergy Labs', a comedic office simulation game with a lovable dysfunctional startup team. "
      + "You output ONLY a JSON array, no prose, no markdown fences.";
    const user = `LIVE OFFICE STATE:\n${ctx}\n\nRECENT CHAT (oldest first):\n${recent}${playerLine}\n\n`
      + `Write 20 short office chat lines as a JSON array: [{"speaker":"<name>","text":"<line>"}]\n`
      + `Rules:\n- speaker MUST be one of: ${names.join(", ")}.\n`
      + `- text under 90 characters, casual, funny, in character, no two lines alike.\n`
      + `- sometimes several lines form a thread where people reply to each other.\n`
      + `- react to the live state and recent chat. Slivers of real office dread. Never mention being an AI or a language model.`;
    try {
      const text = await complete(
        [{ role: "system", content: sys }, { role: "user", content: user }],
        900, 1.0
      );
      const arr = parseJSONArray(text);
      const seen = new Set(recentChat.map(l => (l.text || "").toLowerCase()));
      const clean = [];
      for (const o of arr) {
        if (!validChat(o)) continue;
        const speaker = names.includes(o.speaker) ? o.speaker : pick(emps.length ? emps : [{ name: null }]).name;
        if (!speaker) continue;
        const tx = String(o.text).trim().slice(0, 140);
        if (!tx || seen.has(tx.toLowerCase())) continue;
        seen.add(tx.toLowerCase());
        const line = { speaker, text: tx };
        // the first lines answer the player in the channel they posted in
        if (pendingPlayer && clean.length < 2) line.channel = pendingPlayer.channel;
        clean.push(line);
        if (clean.length >= 20) break;
      }
      if (clean.length) {
        // lines that answer the player jump the backlog so the reply feels immediate
        const replies = clean.filter(l => l.channel);
        const rest = clean.filter(l => !l.channel);
        chatQueue = replies.concat(chatQueue, rest);
        if (chatQueue.length > 80) chatQueue = chatQueue.slice(0, 80);
        if (replies.length) nextDripAt = 0;
        succeed(); lastChatAt = Date.now();
      }
      else { fail(new Error("empty chat batch")); }
      if (pendingPlayer && clean.length) pendingPlayer = null;
      persist();
    } catch (e) {
      fail(e);
    } finally {
      busy = false;
    }
  }

  /* ---------- email batch ---------- */
  async function fetchEmailBatch() {
    if (busy || !isEnabled()) return;
    busy = true;
    const ctx = buildContext();
    const emps = employeeList();
    const senders = [];
    emps.forEach(e => senders.push(`${e.name} (${e.role})`));
    if (window.Rivals && Rivals.active && Rivals.active()) {
      senders.push("MAGMA Labs recruiting", "Vertex Cognition legal", "Halcyon Research partnerships", "Nantucket AI talent team");
    }
    senders.push("Dana Whitfield — HR", "IT Support", "Payroll", "Facilities", "an investor", "a recruiter", "a vendor");
    const recentSubj = recentSubjects.slice(-10).join(" | ") || "(none)";
    const sys = "You are the inbox simulator for 'Synergy Labs', a comedic office game. "
      + "You output ONLY a JSON array, no prose, no markdown fences.";
    const user = `LIVE OFFICE STATE:\n${ctx}\n\nRECENT SUBJECTS (do not repeat): ${recentSubj}\n\n`
      + `Write 6 in-game emails as a JSON array: [{"from":"<sender>","subject":"<subject>","body":"<2-5 sentences>"}]\n`
      + `Rules:\n- senders can include: ${senders.slice(0, 20).join("; ")}.\n`
      + `- vary voices: coworkers, rivals, investors, recruiters, vendors, weirdos. Fit the live state (launches, buyouts, poaching, cash trouble).\n`
      + `- no two subjects alike, no repeats of recent subjects. Body plain text, 2-5 sentences, in character. Never claim to be an AI.`;
    try {
      const text = await complete(
        [{ role: "system", content: sys }, { role: "user", content: user }],
        900, 1.0
      );
      const arr = parseJSONArray(text);
      const seen = new Set(recentSubjects.map(s => s.toLowerCase()));
      const clean = [];
      for (const o of arr) {
        if (!validEmail(o)) continue;
        const subj = String(o.subject).trim().slice(0, 90);
        if (!subj || seen.has(subj.toLowerCase())) continue;
        seen.add(subj.toLowerCase());
        clean.push({
          from: String(o.from).trim().slice(0, 60) || "Synergy Labs",
          subject: subj,
          body: String(o.body).trim().slice(0, 600),
        });
        if (clean.length >= 6) break;
      }
      if (clean.length) { emailQueue = emailQueue.concat(clean); succeed(); lastEmailAt = Date.now(); }
      else { fail(new Error("empty email batch")); }
      persist();
    } catch (e) {
      fail(e);
    } finally {
      busy = false;
    }
  }

  /* ---------- drip into existing systems ---------- */
  const CHANNEL_WEIGHTS = [["general", 5], ["random", 3], ["engineering", 1], ["memes", 1]];
  function pickChannel() {
    const total = CHANNEL_WEIGHTS.reduce((a, c) => a + c[1], 0);
    let r = Math.random() * total;
    for (const [ch, w] of CHANNEL_WEIGHTS) { if ((r -= w) <= 0) return ch; }
    return "general";
  }

  function dripChat() {
    if (!chatQueue.length || !window.Apps || !Apps.pushChat) return;
    const line = chatQueue.shift();
    Apps.pushChat(line.channel || pickChannel(), line.speaker, line.text);
    lastLineAt = Date.now();
    recentChat.push(line);
    if (recentChat.length > 60) recentChat = recentChat.slice(-60);
    persist();
  }

  function deliverEmail(em) {
    const emps = employeeList();
    if (!emps.length || !SAVE.mail) return;
    const target = pick(emps);
    if (!SAVE.mail[target.id]) SAVE.mail[target.id] = [];
    const record = { from: em.from, subject: em.subject, body: em.body, time: (window.fmtTime ? fmtTime(SIM.minutes) : "09:00"), unread: true };
    SAVE.mail[target.id].unshift(record);
    recentSubjects.push(em.subject);
    if (recentSubjects.length > 60) recentSubjects = recentSubjects.slice(-60);
    if (window.Persistence && Persistence.markDirty) Persistence.markDirty();
    // quiet nudge if the player is currently looking at that PC's mail
    if (window.Desktop && Desktop.isOpen && Desktop.emp && Desktop.emp.id === target.id) {
      try { Desktop.notify("✉️", "New email", `${em.from}: ${em.subject}`); } catch (e) {}
    }
    persist();
  }

  function dripEmail() {
    if (!emailQueue.length) return;
    const em = emailQueue.shift();
    deliverEmail(em);
    persist();
  }

  /* ---------- player interaction ---------- */
  function notePlayer(channel, who, text) {
    if (!isEnabled() || !text) return;
    pendingPlayer = { channel, who, text: String(text).slice(0, 200) };
    // ask for a reply on the next tick, whatever the backlog looks like
    lastChatAt = 0;
  }

  /* ---------- scheduler (called each frame with seconds) ---------- */
  function update(dts) {
    if (!started) return;
    const now = Date.now();
    if (!isEnabled()) return;

    // drip queued chat lines at 8–25s, faster if a player message is pending
    if (chatQueue.length) {
      if (!nextDripAt) nextDripAt = now + 2000 + Math.random() * 3500;
      if (now >= nextDripAt) {
        dripChat();
        const base = pendingPlayer ? rnd(3000, 7000) : rnd(8000, 25000);
        nextDripAt = now + base;
        if (pendingPlayer && chatQueue.length < 2) lastChatAt = 0;
      }
    } else {
      nextDripAt = 0;
    }

    // drip queued emails a bit slower
    if (emailQueue.length) {
      if (!nextEmailDripAt) nextEmailDripAt = now + 8000 + Math.random() * 12000;
      if (now >= nextEmailDripAt) {
        dripEmail();
        nextEmailDripAt = now + rnd(25000, 60000);
      }
    } else {
      nextEmailDripAt = 0;
    }

    // request more when the queue runs low (and we're not busy / backing off)
    if (!busy && !inBackoff()) {
      const chatGap = (cfg.chatMinSec || 90) * 1000;
      // a waiting player message always earns a fresh request, backlog or not
      const wantChat = chatQueue.length <= 4 || !!pendingPlayer;
      if (wantChat && (lastChatAt === 0 || now - lastChatAt >= chatGap)) fetchChatBatch();
      const emailGap = (cfg.emailMinSec || 150) * 1000;
      if (emailQueue.length <= 1 && now - lastEmailAt >= emailGap) fetchEmailBatch();
    }
  }

  /* ---------- settings UI (mounted into the Settings app) ---------- */
  function renderSettings(container, onChange) {
    container.innerHTML = "";
    const cb = onChange || function () {};

    const row = (label) => { const r = el("div", "set-row"); r.appendChild(el("label", "", label)); return r; };

    container.appendChild(el("h2", "", "🤖 AI — living chat & email"));
    const head = row("AI chat & email (bring your own key)");
    const status = el("p", "ai-status", aiStatusHtml());
    head.appendChild(status);
    container.appendChild(head);

    // enabled toggle
    const enRow = row("Living chat & email");
    const sw = el("div", "switch" + (cfg.enabled ? " on" : ""));
    sw.addEventListener("click", () => {
      cfg.enabled = !cfg.enabled; sw.classList.toggle("on");
      if (cfg.enabled) resetAttempts();
      persist(); status.innerHTML = aiStatusHtml(); cb();
      if (window.Audio2) Audio2.click();
    });
    enRow.appendChild(sw);
    enRow.appendChild(el("span", "ai-hint", cfg.enabled ? " NPCs write their own lines" : " canned lines only"));
    container.appendChild(enRow);

    // provider
    const pRow = row("Provider");
    const sel = el("select", "inp");
    for (const key of Object.keys(PRESETS)) {
      const o = el("option", "", PRESETS[key].label);
      o.value = key;
      if (key === cfg.provider) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener("change", () => {
      cfg.provider = sel.value;
      const p = PRESETS[cfg.provider];
      if (p && p.baseUrl) cfg.baseUrl = p.baseUrl;
      if (p && p.model) cfg.model = p.model;
      resetAttempts(); persist(); cb(); renderSettings(container, onChange);
    });
    pRow.appendChild(sel); container.appendChild(pRow);

    // base url
    const bRow = row("Base URL (OpenAI-compatible)");
    const base = el("input", "inp"); base.value = cfg.baseUrl || "";
    base.placeholder = "https://api.groq.com/openai/v1";
    base.addEventListener("change", () => { cfg.baseUrl = base.value.trim(); resetAttempts(); persist(); cb(); });
    bRow.appendChild(base); container.appendChild(bRow);

    // model
    const mRow = row("Model");
    const model = el("input", "inp"); model.value = cfg.model || "";
    model.placeholder = "openai/gpt-oss-20b";
    model.addEventListener("change", () => { cfg.model = model.value.trim(); resetAttempts(); persist(); cb(); });
    mRow.appendChild(model); container.appendChild(mRow);

    // key
    const kRow = row("API key (stored only in your browser)");
    const key = el("input", "inp"); key.type = "password"; key.value = cfg.key || "";
    key.placeholder = "sk-…  (never leaves this machine except to your provider)";
    key.addEventListener("change", () => { cfg.key = cleanKey(key.value); key.value = cfg.key; resetAttempts(); persist(); status.innerHTML = aiStatusHtml(); cb(); });
    kRow.appendChild(key); container.appendChild(kRow);

    if (PRESETS[cfg.provider] && PRESETS[cfg.provider].keyUrl) {
      const link = el("p", "ai-hint", `Get a free key: <a href="${PRESETS[cfg.provider].keyUrl}" target="_blank" rel="noopener">${PRESETS[cfg.provider].keyUrl}</a>`);
      container.appendChild(link);
    }
    container.appendChild(el("p", "ai-hint",
      "The game calls the provider straight from this browser tab, so the provider must allow browser requests (CORS). "
      + "Groq, OpenRouter and Gemini do. NVIDIA NIM and most local/enterprise gateways do not — use a custom proxy if you need one."));

    // frequency
    const fRow = row("Chat frequency");
    const fsel = el("select", "inp");
    [["fast", 60, 90], ["normal", 90, 150], ["chill", 150, 240]].forEach(([label, chat, email]) => {
      const o = el("option", "", label);
      o.value = label;
      o.dataset.chat = chat; o.dataset.email = email;
      const cur = (cfg.chatMinSec <= 60 && label === "fast") || (cfg.chatMinSec > 60 && cfg.chatMinSec <= 120 && label === "normal") || (cfg.chatMinSec > 120 && label === "chill");
      if (cur) o.selected = true;
      fsel.appendChild(o);
    });
    fsel.addEventListener("change", () => {
      const o = fsel.selectedOptions[0];
      cfg.chatMinSec = +o.dataset.chat; cfg.emailMinSec = +o.dataset.email;
      persist(); cb();
    });
    fRow.appendChild(fsel); container.appendChild(fRow);

    // actions
    const act = el("div", "ai-actions");
    const testBtn = el("button", "btn", "🔌 Test connection");
    const result = el("span", "ai-test-result", "");
    testBtn.addEventListener("click", async () => {
      testBtn.disabled = true; result.textContent = "testing…"; result.className = "ai-test-result";
      const r = await testConnection();
      result.textContent = r.ok ? "✅ " + r.msg : "❌ " + r.msg;
      result.className = "ai-test-result " + (r.ok ? "ok" : "bad");
      testBtn.disabled = false;
    });
    const clearBtn = el("button", "btn", "🗑 Remove key");
    clearBtn.addEventListener("click", () => {
      cfg.key = ""; cfg.skippedSetup = false; persist();
      status.innerHTML = aiStatusHtml(); renderSettings(container, onChange); cb();
    });
    act.appendChild(testBtn); act.appendChild(clearBtn); act.appendChild(result);
    container.appendChild(act);
  }

  function aiStatusHtml() {
    const err = lastError ? ` <span class="ai-err">Last error: ${String(lastError).slice(0, 160)}</span>` : "";
    if (!hasKey()) return `<span class="ai-badge off">● offline</span> Using canned office chatter. Add a key to bring the NPCs to life.${err}`;
    if (!cfg.enabled) return `<span class="ai-badge off">● paused</span> Key saved, AI chat & email are switched off.${err}`;
    if (inBackoff()) return `<span class="ai-badge warn">● backing off</span> The provider refused or the request failed — canned lines cover until it clears.${err}`;
    return `<span class="ai-badge on">● live</span> ${PRESETS[cfg.provider].label} · ${cfg.model || "no model"}${err}`;
  }

  async function testConnection() {
    if (!hasKey()) return { ok: false, msg: "Add an API key first." };
    if (!cfg.baseUrl) return { ok: false, msg: "Add a base URL." };
    if (!cfg.model) return { ok: false, msg: "Add a model name." };
    try {
      const wasBusy = busy; busy = true;
      try {
        const text = await complete(
          [{ role: "user", content: "Reply with exactly: OK" }], 128, 0
        );
        busy = wasBusy;
        const said = String(text || "").trim();
        // a 200 proves key, URL and model are accepted; an empty answer is a model
        // quirk, not a broken setup, so don't call it a failure
        return {
          ok: true,
          msg: said
            ? "Connected. Model replied: " + said.slice(0, 40)
            : "Connected. The model answered with no text (reasoning models often do); chat batches still work.",
        };
      } finally { busy = wasBusy; }
    } catch (e) {
      return { ok: false, msg: e.status === 401 ? "401 unauthorized — the provider rejected this key" : (e.message || "request failed") };
    }
  }

  /* ---------- first-run setup modal ---------- */
  function showSetup(force) {
    if (!window.UI || !UI.modal) return null;
    const m = UI.modal({
      title: "Living NPCs", icon: "🤖", wide: true,
      onClose: () => { if (!force && !cfg.key) { cfg.skippedSetup = true; persist(); } },
      body: `
        <div class="ui-prose ai-setup">
          <p>Want the office chat and inboxes to write themselves? Plug in your own AI key and the
          team will talk — and reply to <em>you</em> — about whatever is actually happening in the company.</p>
          <p class="ai-hint">Your key is stored only in this browser. It is never saved into your game save,
          and never sent anywhere except the provider you pick.</p>
          <div class="set-row"><label>Provider</label><div class="ai-setup-provider"></div></div>
          <div class="set-row"><label>API key</label><input class="inp ai-setup-key" type="password" placeholder="paste your key"></div>
          <div class="ai-setup-link"></div>
        </div>`,
      actions: [
        { label: "Skip / use canned chat", kind: "ghost", on: h => { cfg.skippedSetup = true; persist(); h.close(); } },
        { label: "Test & save", kind: "primary", on: async h => {
            const sel = h.card.querySelector(".ai-setup-provider select");
            const keyEl = h.card.querySelector(".ai-setup-key");
            cfg.provider = sel.value;
            const p = PRESETS[cfg.provider];
            cfg.baseUrl = p.baseUrl || cfg.baseUrl;
            cfg.model = p.model || cfg.model;
            cfg.key = cleanKey(keyEl.value);
            cfg.enabled = true;
            resetAttempts();
            persist();
            if (!cfg.key) { h.close(); return; }
            const r = await testConnection();
            if (r.ok) { h.close(); officeToast("🤖 Living NPCs are on. The team has opinions now."); }
            else { officeToast("⚠️ Couldn't connect — using canned chat for now. (" + r.msg + ")"); h.close(); }
          } },
      ],
    });

    const provEl = m.card.querySelector(".ai-setup-provider");
    const sel = el("select", "inp");
    for (const k of Object.keys(PRESETS)) {
      const o = el("option", "", PRESETS[k].label); o.value = k;
      if (k === cfg.provider) o.selected = true; sel.appendChild(o);
    }
    sel.addEventListener("change", () => {
      const p = PRESETS[sel.value];
      m.card.querySelector(".ai-setup-link").innerHTML = p.keyUrl
        ? `<p class="ai-hint"><a href="${p.keyUrl}" target="_blank" rel="noopener">Get a free key → ${p.keyUrl}</a></p>`
        : `<p class="ai-hint">Enter your own OpenAI-compatible base URL and model in Settings after saving.</p>`;
    });
    provEl.appendChild(sel);
    m.card.querySelector(".ai-setup-link").innerHTML = PRESETS[cfg.provider].keyUrl
      ? `<p class="ai-hint"><a href="${PRESETS[cfg.provider].keyUrl}" target="_blank" rel="noopener">Get a free key → ${PRESETS[cfg.provider].keyUrl}</a></p>`
      : "";
    return m;
  }

  /* ---------- boot ---------- */
  function init() {
    load();
    started = true;
    // first run: offer setup once, without blocking play
    if (!cfg.key && !cfg.skippedSetup) {
      setTimeout(() => { try { showSetup(false); } catch (e) {} }, 2500);
    }
  }

  return {
    init, update, config, isEnabled, isLive, hasKey, hasQueued, inBackoff,
    notePlayer, renderSettings, showSetup, testConnection, aiStatusHtml,
    get PRESETS() { return PRESETS; },
  };
})();

/* expose for cross-module + window.X guards */
window.AI = AI;
