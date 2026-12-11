/* ===== arcade.js — playable minigames =====
 * Every game is a self-contained modal with a fixed tick loop, keyboard input,
 * and a score that pays out cash/morale/xp through Arcade.payout().
 */
"use strict";

const Arcade = (() => {
  /* ---------- shared helpers ---------- */
  function shell(title, icon, hint, build) {
    const m = UI.modal({
      title, icon, wide: true, noClose: true,
      body: `<div class="arc-stage">
          <div class="arc-hud">
            <span class="arc-score">SCORE <b>0</b></span>
            <span class="arc-meta">${hint || ""}</span>
            <span class="arc-life"></span>
          </div>
          <div class="arc-canvas-wrap"></div>
          <div class="arc-foot"></div>
        </div>`,
    });
    const stage = m.card.querySelector(".arc-stage");
    const wrapEl = stage.querySelector(".arc-canvas-wrap");
    const foot = stage.querySelector(".arc-foot");
    const scoreEl = stage.querySelector(".arc-score b");
    const lifeEl = stage.querySelector(".arc-life");
    const api = {
      m, stage, wrap: wrapEl, foot,
      setScore(v) { scoreEl.textContent = v; },
      setLife(html) { lifeEl.innerHTML = html; },
      end(code, msg, score) { finish(code, msg, score); },
    };
    let finished = false;
    let cleanup = null;
    function finish(code, msg, score) {
      if (finished) return;
      finished = true;
      if (cleanup) cleanup();
      const payload = payout(code, score || 0);
      foot.innerHTML = `
        <div class="arc-over">
          <div class="arc-over-title">${code === "win" ? "🏆 CLEARED" : "💥 GAME OVER"}</div>
          <div class="arc-over-msg">${msg || ""}</div>
          <div class="arc-over-reward">${payload.html}</div>
        </div>`;
      const row = el("div", "arc-over-actions");
      const again = el("button", "ui-btn primary", "↻ Play again");
      again.addEventListener("click", () => { m.close(); setTimeout(() => build(api, true), 120); });
      const done = el("button", "ui-btn ghost", "✕ Done");
      done.addEventListener("click", () => m.close());
      row.append(again, done);
      foot.appendChild(row);
      Audio2.chime();
    }
    api.onCleanup = fn => { cleanup = fn; };
    build(api, false);
    return m;
  }

  /* payout table: money + morale + xp, and a session high score in SAVE */
  function payout(code, score) {
    if (!SAVE.arcade) SAVE.arcade = { plays: 0, best: {}, coins: 0 };
    SAVE.arcade.plays++;
    const mult = code === "win" ? 1 : 0.35;
    const coins = Math.round((score * 0.06 * mult) * 10) / 10;
    const cash = Math.max(0, Math.round(coins * 12));
    SAVE.arcade.coins = Math.round((SAVE.arcade.coins + coins) * 100) / 100;
    if (cash) SAVE.company.cash += cash;
    const morale = code === "win" ? 4 : 1;
    for (const e of SIM.employees) if (e.status === "active") e.morale = clamp(e.morale + morale * 0.4, 0, 100);
    if (window.Progression) Progression.addXp(Math.round(6 + score * 0.05), "arcade");
    Persistence.markDirty();
    const bits = [];
    if (cash) bits.push(`<b style="color:#59c98f">+$${cash}</b>`);
    if (coins) bits.push(`<b style="color:#ffc83d">+${coins} 🪙</b>`);
    bits.push(`<b style="color:#9cc3ff">+${Math.round(6 + score * 0.05)} XP</b>`);
    return { html: bits.join(" · "), coins, cash };
  }

  /* input plumbing that always cleans itself up */
  function keyListener(handler) {
    const fn = e => {
      const k = e.key;
      if ([" ", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(k)) e.preventDefault();
      handler(k, e);
    };
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }

  /* ================= 1. BUG SQUASH ================= */
  function bugSquash() {
    shell("Bug Squash", "🐛", "Click bugs before they escape. Don't click the good pull requests.", api => {
      const cv = el("canvas", "arc-canvas"); cv.width = 720; cv.height = 420;
      api.wrap.appendChild(cv);
      const c = cv.getContext("2d");
      let bugs = [], t = 0, score = 0, lives = 3, spawnAcc = 0, over = false, raf;

      cv.addEventListener("mousedown", e => {
        if (over) return;
        const r = cv.getBoundingClientRect();
        const x = (e.clientX - r.left) * (cv.width / r.width);
        const y = (e.clientY - r.top) * (cv.height / r.height);
        for (let i = bugs.length - 1; i >= 0; i--) {
          const b = bugs[i];
          if (Math.hypot(b.x - x, b.y - y) < b.r + 6) {
            if (b.kind === "bug") { score += b.big ? 40 : 15; Audio2.pop(); }
            else { score = Math.max(0, score - 25); lives--; Audio2.error(); }
            bugs.splice(i, 1); api.setScore(score); break;
          }
        }
      });

      function spawn() {
        const big = Math.random() < 0.22;
        bugs.push({
          x: rnd(30, cv.width - 30), y: rnd(48, cv.height - 30),
          r: big ? 22 : 14, big,
          kind: Math.random() < 0.16 ? "pr" : "bug",
          vx: rnd(-26, 26), vy: rnd(-26, 26),
          life: big ? rnd(3.4, 4.6) : rnd(2.2, 3.4), max: 4,
        });
      }

      let last = performance.now();
      function loop(now) {
        if (over) return;
        const dt = Math.min((now - last) / 1000, 0.05); last = now; t += dt;
        spawnAcc += dt;
        const spawnRate = Math.max(0.28, 0.9 - t * 0.014);
        if (spawnAcc > spawnRate) { spawnAcc = 0; spawn(); }
        c.fillStyle = "#0d1120"; c.fillRect(0, 0, cv.width, cv.height);
        for (let i = 0; i < 22; i++) {
          c.fillStyle = `rgba(90,140,255,${0.02 + ((i * 7) % 5) * 0.006})`;
          c.fillRect(0, i * 20, cv.width, 1);
        }
        for (let i = bugs.length - 1; i >= 0; i--) {
          const b = bugs[i];
          b.x += b.vx * dt; b.y += b.vy * dt;
          if (b.x < b.r || b.x > cv.width - b.r) b.vx *= -1;
          if (b.y < b.r + 40 || b.y > cv.height - b.r) b.vy *= -1;
          b.life -= dt;
          if (b.life <= 0) { if (b.kind === "bug") lives--; bugs.splice(i, 1); Audio2.error(); continue; }
          const fade = clamp(b.life / 1.2, 0, 1);
          c.globalAlpha = 0.35 + fade * 0.65;
          if (b.kind === "pr") {
            c.fillStyle = "#59c98f"; c.fillRect(b.x - b.r, b.y - b.r * 0.7, b.r * 2, b.r * 1.4);
            c.fillStyle = "#0d1120"; c.font = `600 ${Math.round(b.r)}px Segoe UI`; c.textAlign = "center";
            c.fillText("PR", b.x, b.y + b.r * 0.35); c.textAlign = "left";
          } else {
            c.fillStyle = b.big ? "#e5647c" : "#c07af0";
            c.beginPath(); c.ellipse(b.x, b.y, b.r, b.r * 0.8, 0, 0, 7); c.fill();
            c.strokeStyle = "#0d1120"; c.lineWidth = 2;
            for (const s of [-1, 1]) { c.beginPath(); c.moveTo(b.x, b.y); c.lineTo(b.x + s * b.r * 0.9, b.y - b.r * 0.75); c.stroke(); }
            c.fillStyle = "#0d1120";
            c.beginPath(); c.arc(b.x - b.r * 0.3, b.y - b.r * 0.2, 2, 0, 7); c.arc(b.x + b.r * 0.3, b.y - b.r * 0.2, 2, 0, 7); c.fill();
          }
          c.globalAlpha = 1;
        }
        api.setLife("❤️".repeat(Math.max(0, lives)));
        if (lives <= 0) { over = true; cancelAnimationFrame(raf); api.end("lose", `The build went red. ${score} points.`, score); return; }
        if (t > 60) { over = true; cancelAnimationFrame(raf); api.end("win", `You squashed ${score} points of bugs. Ship it.`, score); return; }
        raf = requestAnimationFrame(loop);
      }
      raf = requestAnimationFrame(loop);
      api.onCleanup(() => { over = true; cancelAnimationFrame(raf); });
    });
  }

  /* ================= 2. COFFEE RUSH ================= */
  function coffeeRush() {
    shell("Coffee Rush", "☕", "← → to catch the cups · keep the team caffeinated", api => {
      const cv = el("canvas", "arc-canvas"); cv.width = 720; cv.height = 420;
      api.wrap.appendChild(cv);
      const c = cv.getContext("2d");
      let px = 360, cups = [], score = 0, lives = 3, t = 0, over = false, raf, last = performance.now();
      let dropAcc = 0;
      const L = keyListener(k => {
        if (k === "ArrowLeft" || k === "a") px = clamp(px - 48, 44, 676);
        if (k === "ArrowRight" || k === "d") px = clamp(px + 48, 44, 676);
      });
      cv.addEventListener("mousemove", e => {
        const r = cv.getBoundingClientRect();
        px = clamp((e.clientX - r.left) * (cv.width / r.width), 44, 676);
      });

      function loop(now) {
        if (over) return;
        const dt = Math.min((now - last) / 1000, 0.05); last = now; t += dt;
        dropAcc += dt;
        const rate = Math.max(0.26, 0.75 - t * 0.012);
        if (dropAcc > rate) {
          dropAcc = 0;
          cups.push({ x: rnd(50, 670), y: -20, vy: rnd(150, 200) + t * 8, kind: Math.random() < 0.16 ? "bad" : "good" });
        }
        c.fillStyle = "#12101a"; c.fillRect(0, 0, cv.width, cv.height);
        // counter
        c.fillStyle = "#2a2233"; c.fillRect(0, cv.height - 46, cv.width, 46);
        for (let i = 0; i < 7; i++) { c.fillStyle = "#332a3d"; c.fillRect(i * 108 + 30, cv.height - 60, 8, 24); }
        // barista
        c.fillStyle = "#c98f5c"; c.fillRect(px - 30, cv.height - 74, 60, 26);
        c.fillStyle = "#e8c84f"; c.fillRect(px - 18, cv.height - 96, 36, 24);
        c.fillStyle = "#12101a"; c.fillRect(px - 12, cv.height - 90, 24, 6);

        for (let i = cups.length - 1; i >= 0; i--) {
          const cu = cups[i];
          cu.y += cu.vy * dt;
          const caught = cu.y > cv.height - 78 && cu.y < cv.height - 46 && Math.abs(cu.x - px) < 34;
          if (caught) {
            if (cu.kind === "good") { score += 10; Audio2.click(); }
            else { lives--; Audio2.error(); }
            cups.splice(i, 1); api.setScore(score); continue;
          }
          if (cu.y > cv.height + 20) {
            if (cu.kind === "good") { lives--; Audio2.error(); }
            cups.splice(i, 1); continue;
          }
          c.fillStyle = cu.kind === "good" ? "#e8e4d8" : "#d13438";
          c.fillRect(cu.x - 11, cu.y - 14, 22, 26);
          c.fillStyle = cu.kind === "good" ? "#8a6f4d" : "#7a1f22";
          c.fillRect(cu.x - 11, cu.y - 14, 22, 6);
          c.strokeStyle = cu.kind === "good" ? "#c9c3b8" : "#e5647c"; c.lineWidth = 3;
          c.beginPath(); c.arc(cu.x + 14, cu.y - 1, 7, -1.2, 1.2); c.stroke();
        }
        api.setLife("❤️".repeat(Math.max(0, lives)));
        if (lives <= 0) { over = true; api.onCleanup(() => {}); api.end("lose", `Decaf incident. ${score} points.`, score); return; }
        if (t > 45) { over = true; api.end("win", `${score} points of pure caffeine logistics.`, score); return; }
        raf = requestAnimationFrame(loop);
      }
      raf = requestAnimationFrame(loop);
      api.onCleanup(() => { over = true; cancelAnimationFrame(raf); L(); });
    });
  }

  /* ================= 3. CODE SPRINT (typing) ================= */
  const SPRINT_WORDS = ["await", "promise", "refactor", "deploy", "rollback", "commit", "branch", "merge", "index", "schema",
    "latency", "throbbing", "quantum", "embedding", "attention", "token", "gradient", "inference", "sharding", "viewport",
    "webpack", "eslint", "hotfix", "standup", "retro", "sprint", "backlog", "sprint", "staging", "prod"];
  function codeSprint() {
    shell("Code Sprint", "⌨️", "Type each word, press Space to lock it in", api => {
      const box = el("div", "arc-sprint");
      box.innerHTML = `<div class="sp-line"><span class="sp-done"></span><span class="sp-caret">|</span><span class="sp-todo"></span></div>
        <div class="sp-input-hint">type…</div>`;
      api.wrap.appendChild(box);
      const done = box.querySelector(".sp-done"), todo = box.querySelector(".sp-todo"), caret = box.querySelector(".sp-caret"), hint = box.querySelector(".sp-input-hint");
      let queue = [], typed = "", score = 0, t = 0, lives = 3, over = false, last = performance.now(), raf;

      function refill() {
        while (queue.length < 8) queue.push(pick(SPRINT_WORDS));
        render();
      }
      function render() {
        done.textContent = queue[0].slice(0, typed.length);
        const rest = queue[0].slice(typed.length);
        todo.textContent = rest.slice(1);
        caret.textContent = rest.slice(0, 1) || "_";
        caret.classList.toggle("ok", rest.length === 0);
        hint.textContent = queue[0];
      }

      const L = keyListener(k => {
        if (over) return;
        if (k === " ") {
          if (typed === queue[0]) { score += 20 + queue[0].length; queue.shift(); refill(); Audio2.click(); }
          else { lives--; Audio2.error(); typed = ""; render(); }
          typed = typed; render(); api.setScore(score); api.setLife("❤️".repeat(Math.max(0, lives)));
          if (lives <= 0) { over = true; api.end("lose", `Syntax error. ${score} points.`, score); }
          return;
        }
        if (k.length !== 1) return;
        if (k === "Backspace") { typed = typed.slice(0, -1); render(); return; }
        const nxt = queue[0][typed.length];
        if (k === nxt) { typed += k; Audio2.key(); render(); }
        else { Audio2.error(); lives--; typed = ""; api.setLife("❤️".repeat(Math.max(0, lives))); render(); if (lives <= 0) { over = true; api.end("lose", `Typo cascade. ${score} points.`, score); } }
      });
      function tick(now) {
        if (over) return;
        const dt = (now - last) / 1000; last = now; t += dt;
        if (t > 40) { over = true; api.end("win", `${score} points. You type like the build is on fire.`, score); return; }
        raf = requestAnimationFrame(tick);
      }
      refill(); api.setLife("❤️❤️❤️");
      raf = requestAnimationFrame(tick);
      api.onCleanup(() => { over = true; L(); cancelAnimationFrame(raf); });
    });
  }

  /* ================= 4. SLIDE THE SHEET (memory grid) ================= */
  function memoryGrid() {
    shell("Slide the Sheet", "📊", "Match every pair of cells", api => {
      const N = 4, pairs = ["📊", "🧮", "📈", "🖥️", "🐛", "☕", "🚀", "🎨"];
      let deck = [], first = null, second = null, opened = 0, moves = 0, score = 0, t = 0, over = false, raf, last = performance.now();
      deck = [...pairs, ...pairs].sort(() => Math.random() - 0.5);
      const wrapEl = el("div", "arc-mem");
      api.wrap.appendChild(wrapEl);
      const cells = deck.map((sym, i) => {
        const d = el("button", "mem-cell", "<span>?</span>");
        d.dataset.sym = sym; d.dataset.i = i;
        d.addEventListener("click", () => flip(d));
        wrapEl.appendChild(d);
        return d;
      });
      function flip(d) {
        if (over || d.classList.contains("open") || (first && second)) return;
        d.classList.add("open"); d.querySelector("span").textContent = d.dataset.sym; Audio2.key();
        if (!first) { first = d; return; }
        second = d;
        moves++;
        const match = first.dataset.sym === second.dataset.sym;
        setTimeout(() => {
          if (match) { first.classList.add("matched"); second.classList.add("matched"); opened++; score += 25; Audio2.pop(); api.setScore(score); }
          else { first.classList.remove("open"); second.classList.remove("open"); first.querySelector("span").textContent = "?"; second.querySelector("span").textContent = "?"; Audio2.error(); }
          first = second = null;
          if (opened === pairs.length) { over = true; api.end("win", `All ${pairs.length} pairs in ${moves} moves. Spreadsheet mastery.`, score + Math.max(0, 80 - moves * 4)); }
        }, 650);
        api.setLife(`mov ${moves}`);
      }
      function tick(now) { if (over) return; const dt = (now - last) / 1000; last = now; t += dt; if (t > 90) { over = true; api.end("lose", `Out of time.`, score); return; } raf = requestAnimationFrame(tick); }
      raf = requestAnimationFrame(tick);
      api.onCleanup(() => { over = true; cancelAnimationFrame(raf); });
    });
  }

  /* ================= 5. ELEVATOR PITCH (choice game) ================= */
  const PITCH_SCENES = [
    { q: "The investor asks: 'What's your moat?'", a: [["Our model is 6 months ahead", 6, 2], ["We have 40 users and vibes", -4, -1], ["Elon tweets about us sometimes", 2, 0]] },
    { q: "'What's your burn rate?'", a: [["Honest number, with a plan", 8, 1], ["'Burn rate is a mindset'", -6, 2], ["Round it down. A lot.", -2, -2]] },
    { q: "'Who else is building this?'", a: [["Name our rivals, calmly", 7, 0], ["'Nobody serious.' (untrue)", -5, -1], ["Change the subject to cake", 1, 1]] },
    { q: "They ask for 20% equity for $2M.", a: [["Counter at 12%", 9, 0], ["Accept immediately", 3, 2], ["Ask for $4M instead", -3, 1]] },
    { q: "'What happens if GLASSWING fails?'", a: [["Explain the pivot plan", 8, 1], ["'It won't.'", 2, -1], ["Laugh nervously", -4, 1]] },
  ];
  function elevatorPitch() {
    shell("Elevator Pitch", "🛗", "Five questions. Don't break eye contact.", api => {
      let i = 0, score = 0, nerves = 0;
      const wrapEl = el("div", "arc-pitch"); api.wrap.appendChild(wrapEl);
      function render() {
        if (i >= PITCH_SCENES.length) {
          const win = score >= 20;
          api.end(win ? "win" : "lose", `Final impression: ${score} points, ${nerves} nervous laughs.`, score);
          return;
        }
        const s = PITCH_SCENES[i];
        wrapEl.innerHTML = `<div class="pitch-q"><span class="pitch-round">${i + 1}/${PITCH_SCENES.length}</span>${s.q}</div>
          <div class="pitch-answers"></div>`;
        const row = wrapEl.querySelector(".pitch-answers");
        s.a.forEach(([label, dScore, dNerves]) => {
          const b = el("button", "pitch-a", label);
          b.addEventListener("click", () => { score += dScore; nerves = Math.max(0, nerves + dNerves); api.setScore(score); i++; render(); Audio2.click(); });
          row.appendChild(b);
        });
        api.setLife(`🎩 nerves ${nerves}`);
      }
      render();
      api.onCleanup(() => {});
    });
  }

  /* ================= 6. STACK THE SERVERS (falling blocks) ================= */
  function stackServers() {
    shell("Stack the Servers", "🗄️", "Space or click to drop. Don't miss the rack.", api => {
      const cv = el("canvas", "arc-canvas"); cv.width = 720; cv.height = 420;
      api.wrap.appendChild(cv);
      const c = cv.getContext("2d");
      let blocks = [], cur = null, score = 0, over = false, raf, last = performance.now(), t = 0, dir = 1, miss = 0;
      function newBlock() {
        const top = blocks[blocks.length - 1];
        const w = top ? top.w : 180;
        cur = { x: 0, w, y: 420 - blocks.length * 34 - 34, speed: 200 + blocks.length * 14 };
        dir = 1;
      }
      newBlock();
      function drop() {
        if (over || !cur) return;
        const top = blocks[blocks.length - 1];
        if (top) {
          const left = Math.max(cur.x, top.x), right = Math.min(cur.x + cur.w, top.x + top.w);
          const overlap = right - left;
          if (overlap <= 0) { over = true; api.end("lose", `Rack collapsed at height ${blocks.length}. ${score} points.`, score); return; }
          if (overlap < cur.w) { cur.w = overlap; cur.x = left; score += 5; miss = 0; }
          score += 10;
        }
        blocks.push({ x: cur.x, y: cur.y, w: cur.w });
        api.setScore(score);
        Audio2.pop();
        if (blocks.length >= 10) { over = true; api.end("win", `Ten racks high. Ops team weeps. ${score} points.`, score + 60); return; }
        newBlock();
      }
      const L = keyListener(k => { if (k === " ") drop(); });
      cv.addEventListener("mousedown", drop);
      function loop(now) {
        if (over) return;
        const dt = Math.min((now - last) / 1000, 0.05); last = now; t += dt;
        if (cur) {
          cur.x += dir * cur.speed * dt;
          if (cur.x + cur.w > 720) { cur.x = 720 - cur.w; dir = -1; }
          if (cur.x < 0) { cur.x = 0; dir = 1; }
        }
        c.fillStyle = "#0b1020"; c.fillRect(0, 0, 720, 420);
        c.fillStyle = "#16203a"; c.fillRect(0, 400, 720, 20);
        blocks.forEach((b, idx) => {
          c.fillStyle = `hsl(${210 + idx * 18},60%,58%)`;
          c.fillRect(b.x, b.y, b.w, 30);
          c.fillStyle = "rgba(0,0,0,.25)"; c.fillRect(b.x, b.y + 22, b.w, 8);
          c.fillStyle = "rgba(255,255,255,.85)"; c.font = "600 11px Segoe UI";
          c.fillText("▤ rack", b.x + 6, b.y + 14);
        });
        if (cur) {
          c.fillStyle = "#59c98f"; c.fillRect(cur.x, cur.y, cur.w, 30);
          c.fillStyle = "rgba(255,255,255,.8)"; c.font = "600 11px Segoe UI"; c.fillText("▤ rack", cur.x + 6, cur.y + 14);
        }
        raf = requestAnimationFrame(loop);
      }
      raf = requestAnimationFrame(loop);
      api.onCleanup(() => { over = true; L(); cancelAnimationFrame(raf); });
    });
  }

  /* ================= 7. WHACK-A-MANAGER ================= */
  function whackManager() {
    shell("Whack-a-Manager", "📋", "Click the meeting invites. Skip the 'quick sync' traps.", api => {
      const wrapEl = el("div", "arc-whack"); api.wrap.appendChild(wrapEl);
      let holes = [], score = 0, lives = 3, t = 0, over = false, raf, last = performance.now(), spawnAcc = 0;
      for (let i = 0; i < 9; i++) {
        const h = el("button", "whack-hole", "<span></span>");
        h.dataset.state = "empty";
        h.addEventListener("click", () => hit(h));
        wrapEl.appendChild(h); holes.push(h);
      }
      function hit(h) {
        if (over || h.dataset.state !== "up") return;
        if (h.dataset.kind === "trap") { lives--; score = Math.max(0, score - 15); Audio2.error(); }
        else { score += 20; Audio2.pop(); }
        h.dataset.state = "empty"; h.textContent = ""; h.className = "whack-hole";
        api.setScore(score); api.setLife("❤️".repeat(Math.max(0, lives)));
      }
      function spawn() {
        const free = holes.filter(h => h.dataset.state === "empty");
        if (!free.length) return;
        const h = pick(free);
        const trap = Math.random() < 0.28;
        h.dataset.state = "up"; h.dataset.kind = trap ? "trap" : "good";
        h.className = "whack-hole up" + (trap ? " trap" : "");
        h.textContent = trap ? "📅" : "📋";
        h.dataset.timer = t + (trap ? 1.5 : 2.1);
      }
      function tick(now) {
        if (over) return;
        const dt = (now - last) / 1000; last = now; t += dt;
        spawnAcc += dt;
        if (spawnAcc > Math.max(0.32, 0.75 - t * 0.02)) { spawnAcc = 0; spawn(); }
        holes.forEach(h => {
          if (h.dataset.state === "up" && t > +h.dataset.timer) { h.dataset.state = "empty"; h.textContent = ""; h.className = "whack-hole"; }
        });
        if (lives <= 0) { over = true; api.end("lose", `Calendar destroyed. ${score} points.`, score); return; }
        if (t > 35) { over = true; api.end("win", `${score} points. Meetings declined.`, score); return; }
        raf = requestAnimationFrame(tick);
      }
      api.setLife("❤️❤️❤️");
      raf = requestAnimationFrame(tick);
      api.onCleanup(() => { over = true; cancelAnimationFrame(raf); });
    });
  }

  /* ================= 8. SOLITAIRE GRID (merge tiles) ================= */
  function mergeTiles() {
    shell("Merge the Metrics", "🔢", "Arrow keys to slide. Equal numbers merge. Reach 256.", api => {
      const N = 4;
      let grid = Array.from({ length: N }, () => Array(N).fill(0));
      let score = 0, over = false;
      const wrapEl = el("div", "arc-merge"); api.wrap.appendChild(wrapEl);
      function spawn() {
        const free = [];
        for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) if (!grid[r][c]) free.push([r, c]);
        if (!free.length) return;
        const [r, c] = pick(free);
        grid[r][c] = Math.random() < 0.9 ? 2 : 4;
      }
      function render() {
        wrapEl.innerHTML = "";
        for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
          const v = grid[r][c];
          wrapEl.appendChild(el("div", "merge-cell v" + Math.min(v, 256) + (v ? " on" : ""), v ? String(v) : ""));
        }
        api.setScore(score);
        api.setLife(score >= 1500 ? "🔥 hot" : "keep merging");
      }
      function slide(dirKey) {
        if (over) return;
        const vec = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[dirKey];
        if (!vec) return;
        const [dr, dc] = vec;
        let moved = false;
        const order = dirKey === "ArrowDown" || dirKey === "ArrowRight" ? [...Array(N).keys()].reverse() : [...Array(N).keys()];
        const merged = Array.from({ length: N }, () => Array(N).fill(false));
        for (const r of order) for (const c of order) {
          if (!grid[r][c]) continue;
          let nr = r, nc = c, val = grid[r][c];
          for (;;) {
            const tr = nr + dr, tc = nc + dc;
            if (tr < 0 || tr >= N || tc < 0 || tc >= N) break;
            if (!grid[tr][tc]) { grid[tr][tc] = val; grid[nr][nc] = 0; nr = tr; nc = tc; moved = true; continue; }
            if (grid[tr][tc] === val && !merged[tr][tc]) {
              grid[tr][tc] = val * 2; grid[nr][nc] = 0; merged[tr][tc] = true;
              score += val * 2; moved = true;
              if (grid[tr][tc] >= 256) { over = true; render(); api.end("win", `You built a 256. Metric achieved.`, score + 120); return; }
              break;
            }
            break;
          }
        }
        if (moved) { Audio2.key(); spawn(); render(); }
        else Audio2.error();
      }
      const L = keyListener(k => { if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(k)) slide(k); });
      spawn(); spawn(); render();
      api.onCleanup(() => { over = true; L(); });
    });
  }

  /* ================= 9. BUDGET BALANCE (reaction) ================= */
  function budgetBalance() {
    shell("Budget Balance", "⚖️", "Keep the ledger in the green — tap only the healthy cells", api => {
      const cv = el("canvas", "arc-canvas"); cv.width = 720; cv.height = 420;
      api.wrap.appendChild(cv);
      const c = cv.getContext("2d");
      let cells = [], score = 0, lives = 3, t = 0, over = false, raf, last = performance.now(), acc = 0;
      cv.addEventListener("mousedown", e => {
        if (over) return;
        const r = cv.getBoundingClientRect();
        const x = (e.clientX - r.left) * (cv.width / r.width), y = (e.clientY - r.top) * (cv.height / r.height);
        for (let i = cells.length - 1; i >= 0; i--) {
          const cl = cells[i];
          if (x > cl.x && x < cl.x + cl.w && y > cl.y && y < cl.y + cl.h) {
            if (cl.bad) { lives--; Audio2.error(); score = Math.max(0, score - 12); }
            else { score += 14; Audio2.pop(); }
            cells.splice(i, 1); api.setScore(score); api.setLife("❤️".repeat(Math.max(0, lives))); return;
          }
        }
      });
      function spawn() {
        const bad = Math.random() < 0.32;
        const w = rnd(56, 96), h = rnd(34, 60);
        cells.push({ x: rnd(10, 720 - w - 10), y: rnd(10, 420 - h - 10), w, h, bad, life: rnd(1.4, 2.4), max: 2.4 });
      }
      function loop(now) {
        if (over) return;
        const dt = Math.min((now - last) / 1000, 0.05); last = now; t += dt;
        acc += dt;
        if (acc > Math.max(0.3, 0.85 - t * 0.02)) { acc = 0; spawn(); }
        c.fillStyle = "#0a1220"; c.fillRect(0, 0, 720, 420);
        c.strokeStyle = "rgba(90,140,255,.12)"; c.lineWidth = 1;
        for (let i = 0; i < 720; i += 40) { c.beginPath(); c.moveTo(i, 0); c.lineTo(i, 420); c.stroke(); }
        for (let i = 0; i < 420; i += 40) { c.beginPath(); c.moveTo(0, i); c.lineTo(720, i); c.stroke(); }
        for (let i = cells.length - 1; i >= 0; i--) {
          const cl = cells[i];
          cl.life -= dt;
          if (cl.life <= 0) { if (!cl.bad) { lives--; Audio2.error(); } cells.splice(i, 1); continue; }
          c.globalAlpha = clamp(cl.life / 0.8, 0.15, 1);
          c.fillStyle = cl.bad ? "#e5647c" : "#59c98f";
          c.fillRect(cl.x, cl.y, cl.w, cl.h);
          c.fillStyle = "rgba(0,0,0,.55)"; c.font = "600 12px Segoe UI";
          c.fillText(cl.bad ? "−" + Math.round(cl.w) : "+" + Math.round(cl.w), cl.x + 8, cl.y + cl.h / 2 + 4);
          c.globalAlpha = 1;
        }
        if (lives <= 0) { over = true; api.end("lose", `Ledger in the red. ${score} points.`, score); return; }
        if (t > 40) { over = true; api.end("win", `Balanced. ${score} points.`, score); return; }
        raf = requestAnimationFrame(loop);
      }
      api.setLife("❤️❤️❤️");
      raf = requestAnimationFrame(loop);
      api.onCleanup(() => { over = true; cancelAnimationFrame(raf); });
    });
  }

  /* ================= registry ================= */
  const GAMES = [
    { id: "bug", name: "Bug Squash", icon: "🐛", desc: "Click the bugs. Don't click the pull requests.", run: bugSquash, unlock: null },
    { id: "coffee", name: "Coffee Rush", icon: "☕", desc: "Catch falling cups. Miss = decaf incident.", run: coffeeRush, unlock: null },
    { id: "sprint", name: "Code Sprint", icon: "⌨️", desc: "Type the words. Spacebar locks them in.", run: codeSprint, unlock: null },
    { id: "sheet", name: "Slide the Sheet", icon: "📊", desc: "Match every pair of cells.", run: memoryGrid, unlock: null },
    { id: "pitch", name: "Elevator Pitch", icon: "🛗", desc: "Five investor questions. Pick well.", run: elevatorPitch, unlock: null },
    { id: "stack", name: "Stack the Servers", icon: "🗄️", desc: "Drop racks onto the stack.", run: stackServers, unlock: null },
    { id: "whack", name: "Whack-a-Manager", icon: "📋", desc: "Accept meetings, dodge the 'quick sync'.", run: whackManager, unlock: null },
    { id: "merge", name: "Merge the Metrics", icon: "🔢", desc: "Slide tiles, merge numbers, reach 256.", run: mergeTiles, unlock: null },
    { id: "budget", name: "Budget Balance", icon: "⚖️", desc: "Tap healthy cells only.", run: budgetBalance, unlock: null },
  ];

  function play(id) {
    const g = GAMES.find(x => x.id === id);
    if (!g) return;
    if (g.unlock && g.unlock() === false) { officeToast("🎟 Purchase the " + g.name + " cabinet first."); return; }
    g.run();
  }

  /* the arcade lobby window */
  function lobby() {
    const m = UI.modal({
      title: "Arcade Corner", icon: "🕹️", wide: true, noClose: true,
      body: `<div class="arc-lobby">
          <div class="arc-lobby-head">
            <div class="arc-lobby-title">INSERT COIN</div>
            <div class="arc-lobby-sub"></div>
          </div>
          <div class="arc-lobby-grid"></div>
        </div>`,
    });
    const grid = m.card.querySelector(".arc-lobby-grid");
    m.card.querySelector(".arc-lobby-sub").textContent =
      `${(SAVE.arcade && SAVE.arcade.coins) || 0} 🪙 banked · ${(SAVE.arcade && SAVE.arcade.plays) || 0} games played`;
    for (const g of GAMES) {
      const card = el("button", "arc-game", `<div class="ag-ic">${g.icon}</div><div class="ag-name">${g.name}</div><div class="ag-desc">${g.desc}</div>`);
      card.addEventListener("click", () => { m.close(); setTimeout(() => play(g.id), 130); });
      grid.appendChild(card);
    }
    const row = el("button", "ui-btn ghost", "✕ Close");
    row.addEventListener("click", () => m.close());
    m.card.querySelector(".ui-card-actions").appendChild(row);
    m.card.querySelector(".ui-card-actions").style.display = "";
  }

  return { play, lobby, GAMES };
})();

/* expose for cross-module + window.X guards */
window.Arcade = Arcade;
