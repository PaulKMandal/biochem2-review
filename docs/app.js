/* Biochem II Review — flashcards, smart review and quizzes.
 * Plain JavaScript, no libraries. Works from a web server (progress saved to
 * the server AND the browser) or opened straight from disk / GitHub Pages
 * (progress saved in the browser).
 */
'use strict';
(function () {
  const BANK = window.QUESTION_BANK || [];
  const BY_ID = Object.create(null);
  BANK.forEach(q => { BY_ID[q.id] = q; });
  const TOPICS = [...new Set(BANK.map(q => q.topic))];
  const LS_KEY = 'biochem2-review/progress/v1';
  const MIN = 60e3, HOUR = 36e5, DAY = 864e5;

  // ---------- dynamic-review tuning ----------
  const GRADES = [
    { key: 'again', label: 'Again', g: 0, help: "didn't know" },
    { key: 'hard', label: 'Hard', g: 0.4, help: 'barely' },
    { key: 'good', label: 'Good', g: 0.8, help: 'knew it' },
    { key: 'easy', label: 'Easy', g: 1, help: 'too easy' },
  ];
  const LEARNED = 0.8;          // mastery at/above this counts as "learned"
  const REVIEW_HALF_LIFE = 2;   // each 2 newer reviews halve an old review's weight
  const DAY_HALF_LIFE = 3;      // every 3 days halves a review's weight
  const PRIOR = 0.15;           // pulls thin / old evidence toward 0 (forgetting)

  // =====================================================================
  // State + storage
  // =====================================================================
  function blankState() {
    return {
      version: 1, updatedAt: 0, resetAt: 0,
      log: [],          // every answer: {id, t, g (0..1), src: 'smart'|'cards'|'quiz'}
      sched: {},        // smart-review schedule per card: {dueTurn, dueTime, streak, interval, t}
      turn: 0,          // number of smart-review answers so far (short-term steps count in cards)
      topics: TOPICS.slice(),
      naive: null,      // {deck:[ids], pos, order:'in'|'shuffle', key}
      smart: { current: null, lastId: null },
      quizzes: [],      // finished quizzes
      quizCur: null,    // quiz in progress
    };
  }

  function normalize(s) {
    const b = blankState();
    if (!s || typeof s !== 'object' || Array.isArray(s)) return b;
    const o = Object.assign(b, s);
    const num = x => typeof x === 'number' && isFinite(x);
    o.resetAt = num(o.resetAt) ? o.resetAt : 0;
    o.updatedAt = num(o.updatedAt) ? o.updatedAt : 0;
    o.turn = num(o.turn) ? o.turn : 0;
    o.log = (Array.isArray(o.log) ? o.log : [])
      .filter(e => e && BY_ID[e.id] && num(e.t) && num(e.g) && e.t >= o.resetAt)
      .map(e => ({ id: e.id, t: e.t, g: Math.max(0, Math.min(1, e.g)), src: String(e.src || '') }));
    o.log.sort((a, b) => a.t - b.t);
    if (!o.sched || typeof o.sched !== 'object' || Array.isArray(o.sched)) o.sched = {};
    for (const id of Object.keys(o.sched)) if (!BY_ID[id] || typeof o.sched[id] !== 'object') delete o.sched[id];
    o.topics = Array.isArray(o.topics) ? o.topics.filter(t => TOPICS.includes(t)) : TOPICS.slice();
    if (!o.topics.length) o.topics = TOPICS.slice();
    if (!o.smart || typeof o.smart !== 'object') o.smart = b.smart;
    if (o.smart.current && !BY_ID[o.smart.current]) o.smart.current = null;
    if (o.naive && !(Array.isArray(o.naive.deck) && o.naive.deck.length && o.naive.deck.every(id => BY_ID[id]))) o.naive = null;
    if (o.naive) o.naive.pos = Math.max(0, Math.min(o.naive.deck.length - 1, o.naive.pos | 0));
    if (o.quizCur && !(Array.isArray(o.quizCur.qids) && o.quizCur.qids.length && o.quizCur.qids.every(id => BY_ID[id]))) o.quizCur = null;
    o.quizzes = (Array.isArray(o.quizzes) ? o.quizzes : [])
      .filter(z => z && z.id && Array.isArray(z.qids) && z.qids.every(id => BY_ID[id]) && Array.isArray(z.scores) && num(z.t) && z.t >= o.resetAt);
    return o;
  }

  // Combine two saved copies (e.g. the server's and this browser's) without losing answers.
  function merge(a, b) {
    const newer = (a.updatedAt || 0) >= (b.updatedAt || 0) ? a : b;
    const older = newer === a ? b : a;
    const out = JSON.parse(JSON.stringify(newer));
    out.resetAt = Math.max(a.resetAt || 0, b.resetAt || 0);
    const key = e => e.id + '|' + e.t + '|' + e.src;
    const seen = new Set(out.log.map(key));
    for (const e of older.log) if (!seen.has(key(e))) out.log.push(e);
    const qseen = new Set(out.quizzes.map(z => z.id));
    for (const z of older.quizzes) if (!qseen.has(z.id)) out.quizzes.push(z);
    out.quizzes.sort((x, y) => x.t - y.t);
    for (const [id, s] of Object.entries(older.sched)) {
      if (!out.sched[id] || (s.t || 0) > (out.sched[id].t || 0)) out.sched[id] = s;
    }
    out.turn = Math.max(a.turn || 0, b.turn || 0);
    return normalize(out);
  }

  let state = blankState();
  let storeMode = 'local';   // 'local' | 'server' | 'server-lost'
  let localOK = true;
  let pushTimer = null;

  function loadLocal() {
    try { return normalize(JSON.parse(localStorage.getItem(LS_KEY))); }
    catch (e) { return blankState(); }
  }

  function save() {
    state.updatedAt = Date.now();
    try { localStorage.setItem(LS_KEY, JSON.stringify(state)); localOK = true; }
    catch (e) { localOK = false; }
    if (storeMode !== 'local') {
      clearTimeout(pushTimer);
      pushTimer = setTimeout(pushNow, 350);
    }
    updateBadge();
  }

  async function pushNow() {
    pushTimer = null;
    try {
      const r = await fetch('api/progress', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(state),
      });
      storeMode = r.ok ? 'server' : 'server-lost';
    } catch (e) { storeMode = 'server-lost'; }
    updateBadge();
  }

  window.addEventListener('pagehide', () => {
    if (pushTimer && navigator.sendBeacon) {
      clearTimeout(pushTimer); pushTimer = null;
      navigator.sendBeacon('api/progress', new Blob([JSON.stringify(state)], { type: 'application/json' }));
    }
  });

  function updateBadge() {
    const el = document.getElementById('save-badge');
    if (!el) return;
    el.classList.remove('warn');
    if (storeMode === 'server') {
      el.textContent = '💾 Saved on this computer';
      el.title = 'Progress is saved to the progress folder by the local server, and in this browser.';
    } else if (storeMode === 'server-lost') {
      el.textContent = '⚠ Server closed — saving in browser only';
      el.title = 'The Start window was closed. Your progress is still kept in this browser and will be copied back next time you use the Start file.';
      el.classList.add('warn');
    } else if (!localOK) {
      el.textContent = '⚠ Not saving (private window?)';
      el.title = 'This browser is blocking storage. Use a normal (not private) window, or the Start file.';
      el.classList.add('warn');
    } else {
      el.textContent = '💾 Saved in this browser';
      el.title = 'Progress is saved in this browser on this device. Use My Progress → Export to back it up or move it.';
    }
  }

  // =====================================================================
  // Helpers
  // =====================================================================
  const $ = sel => document.querySelector(sel);
  const app = () => document.getElementById('app');
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pct = x => Math.round(x * 100) + '%';
  const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  const range = n => Array.from({ length: n }, (_, i) => i);
  const stripTags = h => h.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

  // Options like "A and B", "All are correct", "None of the answers..." or bare
  // letters that point at a picture only make sense in their original order.
  function fixedOrder(q) {
    return (q.options || []).some(o => {
      const t = stripTags(o);
      return /^[A-E]$/.test(t) || /\b[A-E]\s+and\s+[A-E]\b/.test(t) ||
        /\b(all|none|both)\b.*\b(correct|above|answers?)\b/i.test(t) || /^all are/i.test(t);
    });
  }

  function topicIds() { return BANK.filter(q => state.topics.includes(q.topic)).map(q => q.id); }

  function fmtDate(t) {
    return new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  function fmtIn(ms) {
    if (ms < HOUR) return Math.max(1, Math.round(ms / MIN)) + ' min';
    if (ms < DAY) return Math.round(ms / HOUR) + ' h';
    return Math.round(ms / DAY) + ' d';
  }
  function qLabel(q) { return esc(q.topic) + ' · Q' + q.num; }

  // =====================================================================
  // Mastery: recency-weighted average of a card's grades.
  // Newer answers count more (by order and by age); old or thin evidence fades toward 0.
  // =====================================================================
  function groupLogs() {
    const by = Object.create(null);
    for (const e of state.log) (by[e.id] || (by[e.id] = [])).push(e);
    return by;
  }
  function mastery(entries, now) {
    if (!entries || !entries.length) return null;
    let sw = 0, swg = 0;
    const n = entries.length;
    for (let i = 0; i < n; i++) {
      const e = entries[i];
      const newer = n - 1 - i;
      const ageDays = Math.max(0, (now - e.t) / DAY);
      const w = Math.pow(0.5, newer / REVIEW_HALF_LIFE) * Math.pow(0.5, ageDays / DAY_HALF_LIFE);
      sw += w; swg += w * e.g;
    }
    return swg / (sw + PRIOR);
  }
  function cardStatus(m) { return m == null ? 'new' : m >= LEARNED ? 'learned' : 'learning'; }

  function topicSummary(ids, by, now) {
    const s = { total: ids.length, new: 0, learning: 0, learned: 0, msum: 0 };
    for (const id of ids) {
      const m = mastery(by[id], now);
      s[cardStatus(m)]++;
      s.msum += m || 0;
    }
    s.avg = ids.length ? s.msum / ids.length : 0;
    return s;
  }

  // =====================================================================
  // Card rendering (shared by flashcards, smart review and quiz review)
  // =====================================================================
  function hintFor(q) {
    if (q.type === 'multi') return '<div class="hint">Select all that apply</div>';
    if (q.type === 'match') return '<div class="hint">Match each item with the correct term</div>';
    return '';
  }

  function cardFront(q) {
    let body = '';
    if (q.type === 'match') {
      body = '<table class="pairs"><tbody>' +
        q.prompts.map(p => `<tr><td>${p}</td><td class="muted">→ ?</td></tr>`).join('') + '</tbody></table>' +
        '<div class="choice-bank"><span class="muted small">Choices:</span>' +
        q.choices.map(c => `<span class="c">${c}</span>`).join('') + '</div>';
    } else {
      body = '<ol class="opts">' + q.options.map((o, i) =>
        `<li><span class="letter">${LETTERS[i]}.</span><div>${o}</div></li>`).join('') + '</ol>';
    }
    return `<div class="qmeta"><span class="face-label">Question</span><span class="chip">${qLabel(q)}</span></div>
      <div class="qtext">${q.html}</div>${hintFor(q)}${body}`;
  }

  function cardBack(q) {
    let body = '';
    if (q.type === 'match') {
      body = '<table class="pairs"><thead><tr><th>Item</th><th>Answer</th></tr></thead><tbody>' +
        q.prompts.map((p, i) => `<tr><td>${p}</td><td class="ans">${q.choices[q.answers[i]]}</td></tr>`).join('') +
        '</tbody></table>';
    } else {
      body = '<ol class="opts">' + q.options.map((o, i) => {
        const ok = q.correct.includes(i);
        return `<li class="${ok ? 'correct' : 'dim'}"><span class="letter">${LETTERS[i]}.</span><div>${o}</div>${ok ? '<span class="mark ok">✓ correct</span>' : ''}</li>`;
      }).join('') + '</ol>';
      if (q.type === 'single' && q.correct.length > 1) body += '<div class="note">Either of the marked answers was accepted.</div>';
      if (q.type === 'multi') body += `<div class="note">${q.correct.length} of ${q.options.length} choices are correct.</div>`;
    }
    return `<div class="qmeta"><span class="face-label">Answer</span><span class="chip">${qLabel(q)}</span></div>
      <div class="qtext">${q.html}</div>${body}`;
  }

  // Shows a flippable card inside `host`. Returns {flip(), isBack()}.
  function mountCard(host, q, startBack, onFlip) {
    let back = !!startBack;
    host.innerHTML = '<div class="card-wrap"><div class="flashcard" role="button" tabindex="0" aria-live="polite"></div></div>' +
      '<div class="tap-hint">Click the card or press <span class="kbd">Space</span> to flip</div>';
    const el = host.querySelector('.flashcard');
    const paint = () => {
      el.className = 'flashcard ' + (back ? 'back' : 'front');
      el.innerHTML = back ? cardBack(q) : cardFront(q);
      el.setAttribute('aria-label', back ? 'Answer side. Activate to see the question.' : 'Question side. Activate to see the answer.');
    };
    paint();
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const flip = () => {
      back = !back;
      if (reduce) { paint(); } else {
        el.classList.remove('flipping'); void el.offsetWidth; el.classList.add('flipping');
        setTimeout(() => { paint(); el.classList.add('flipping'); }, 170);
      }
      if (onFlip) onFlip(back);
    };
    el.addEventListener('click', flip);
    el.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); flip(); } });
    return { flip, isBack: () => back };
  }

  // Topic filter (shared by all modes)
  function topicPicker(onChange) {
    const wrap = document.createElement('div');
    wrap.className = 'topics';
    wrap.innerHTML = '<span class="label">Topics:</span>' + TOPICS.map(t =>
      `<button type="button" class="chip-toggle" aria-pressed="${state.topics.includes(t)}" data-topic="${esc(t)}">${esc(t)}</button>`).join('');
    wrap.addEventListener('click', e => {
      const b = e.target.closest('[data-topic]');
      if (!b) return;
      const t = b.dataset.topic;
      let next = state.topics.includes(t) ? state.topics.filter(x => x !== t) : state.topics.concat(t);
      if (!next.length) next = [t];  // keep at least one
      state.topics = TOPICS.filter(x => next.includes(x));
      save();
      onChange();
    });
    return wrap;
  }

  // =====================================================================
  // Views
  // =====================================================================
  let keyHandler = null;

  function viewHome() {
    const now = Date.now();
    const by = groupLogs();
    const rows = TOPICS.map(t => {
      const ids = BANK.filter(q => q.topic === t).map(q => q.id);
      const s = topicSummary(ids, by, now);
      return `<div class="topic-row"><div class="row spread"><b>${esc(t)}</b>
        <span class="muted small">${s.learned} learned · ${s.learning} learning · ${s.new} new</span></div>
        <div class="bar"><span class="s-learned" style="width:${100 * s.learned / s.total}%"></span><span class="s-learning" style="width:${100 * s.learning / s.total}%"></span></div></div>`;
    }).join('');
    const due = smartCounts(now).due;
    app().innerHTML = `
      <h1>Biochem II Final Review</h1>
      <p class="muted">${BANK.length} questions from the Carbohydrate exam, Fats exam and Protein catabolism quiz. Pick a way to study:</p>
      <div class="grid">
        <div class="panel mode-card"><div class="icon">🗂️</div><h3>Flashcards</h3>
          <p>Go through every card in order (or shuffled). Question on the front, answer on the back.</p>
          <a class="btn" href="#/flashcards">Open flashcards</a></div>
        <div class="panel mode-card"><div class="icon">🧠</div><h3>Smart Review</h3>
          <p>Anki-style: rate how well you knew each card. Cards you miss come back within a few cards; cards you know get spaced out. Your recent answers count the most.</p>
          <a class="btn primary" href="#/smart">Start smart review${due ? ` (${due} due)` : ''}</a></div>
        <div class="panel mode-card"><div class="icon">📝</div><h3>Practice Quiz</h3>
          <p>Answer questions like the real exam, then get a score and see what you missed.</p>
          <a class="btn" href="#/quiz">${state.quizCur ? 'Resume quiz' : 'Take a quiz'}</a></div>
      </div>
      <div class="panel"><h2 style="margin-top:0">Your progress</h2>${rows}
        <p class="small muted" style="margin-bottom:0"><span class="c-learned">■</span> learned &nbsp; <span class="c-learning">■</span> still learning &nbsp; grey = not seen yet. <a href="#/progress">More details →</a></p></div>`;
  }

  // ---------------- Flashcards (simple / "naive") ----------------
  function buildDeck(order) {
    const ids = topicIds();
    state.naive = { deck: order === 'shuffle' ? shuffle(ids) : ids, pos: 0, order, key: state.topics.join('|') };
    save();
  }

  function viewFlashcards() {
    if (!state.naive || state.naive.key !== state.topics.join('|')) buildDeck(state.naive ? state.naive.order : 'in');
    const n = state.naive;
    const q = BY_ID[n.deck[n.pos]];
    app().innerHTML = `<h1>Flashcards</h1>
      <div id="tp"></div>
      <div class="progress-line"><span>Card <b>${n.pos + 1}</b> of ${n.deck.length}</span>
        <span class="row"><button class="btn" id="order">${n.order === 'shuffle' ? '🔀 Shuffled' : '➡️ In order'} — change</button>
        <button class="btn" id="restart">↺ Start over</button></span></div>
      <div class="bar-fill" style="margin-bottom:14px"><span style="width:${100 * (n.pos + 1) / n.deck.length}%"></span></div>
      <div id="card"></div>
      <div class="controls" id="ctl"></div>`;
    $('#tp').appendChild(topicPicker(() => { buildDeck(n.order); viewFlashcards(); }));
    const go = d => {
      const p = n.pos + d;
      if (p < 0 || p >= n.deck.length) return;
      n.pos = p; save(); viewFlashcards();
    };
    const record = g => {
      state.log.push({ id: q.id, t: Date.now(), g, src: 'cards' });
      if (n.pos < n.deck.length - 1) { n.pos++; save(); viewFlashcards(); }
      else { save(); viewFlashcardsDone(); }
    };
    const paintCtl = back => {
      $('#ctl').innerHTML = `
        <button class="btn" id="prev" ${n.pos === 0 ? 'disabled' : ''}>← Previous</button>
        ${back ? `<button class="btn danger" id="miss">✗ Missed it <span class="kbd">1</span></button>
                  <button class="btn primary" id="got">✓ Got it <span class="kbd">2</span></button>`
          : '<button class="btn primary" id="show">Show answer <span class="kbd">Space</span></button>'}
        <button class="btn" id="next" ${n.pos >= n.deck.length - 1 ? 'disabled' : ''}>Next →</button>`;
      $('#prev').onclick = () => go(-1);
      $('#next').onclick = () => go(1);
      if (back) { $('#miss').onclick = () => record(0); $('#got').onclick = () => record(0.8); }
      else $('#show').onclick = () => card.flip();
    };
    const card = mountCard($('#card'), q, false, paintCtl);
    paintCtl(false);
    $('#order').onclick = () => { buildDeck(n.order === 'shuffle' ? 'in' : 'shuffle'); viewFlashcards(); };
    $('#restart').onclick = () => { buildDeck(n.order); viewFlashcards(); };
    keyHandler = e => {
      if (e.key === ' ') { e.preventDefault(); card.flip(); }
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
      else if (card.isBack() && e.key === '1') record(0);
      else if (card.isBack() && e.key === '2') record(0.8);
    };
  }

  function viewFlashcardsDone() {
    app().innerHTML = `<div class="panel empty"><div class="big-emoji">🎉</div><h2>You reached the end of the deck</h2>
      <p class="muted">Your "Got it / Missed it" answers also feed Smart Review.</p>
      <div class="row" style="justify-content:center">
        <button class="btn" id="again">↺ Go through again</button>
        <button class="btn" id="shuf">🔀 Shuffle and go again</button>
        <a class="btn primary" href="#/smart">Smart Review →</a></div></div>`;
    $('#again').onclick = () => { buildDeck('in'); viewFlashcards(); };
    $('#shuf').onclick = () => { buildDeck('shuffle'); viewFlashcards(); };
  }

  // ---------------- Smart Review (dynamic, short-term Anki-like) ----------------
  function isDue(id, now) {
    const s = state.sched[id];
    if (!s) return true;
    return (s.dueTurn == null || s.dueTurn <= state.turn) && (s.dueTime || 0) <= now;
  }

  function smartCounts(now) {
    const by = groupLogs();
    const ids = topicIds();
    const c = topicSummary(ids, by, now);
    c.due = ids.filter(id => isDue(id, now)).length;
    return c;
  }

  // Choose the next card. Returns an id, or null when everything is scheduled for later.
  function pickNext(now, ahead) {
    const ids = topicIds();
    const last = state.smart.lastId;
    const pool = ids.length > 1 ? ids.filter(id => id !== last) : ids;
    const by = groupLogs();
    const score = id => {
      const e = by[id];
      const m = mastery(e, now);
      if (m == null) return 1.3 + Math.random() * 0.2;          // new cards
      const since = (now - e[e.length - 1].t) / DAY;
      return (1 - m) + Math.min(since, 1) * 0.25 + Math.random() * 0.08;
    };
    // 1) cards in short-term learning steps whose turn has come (oldest first)
    const stepping = pool.filter(id => state.sched[id] && state.sched[id].dueTurn != null);
    const ready = stepping.filter(id => isDue(id, now)).sort((a, b) => state.sched[a].dueTurn - state.sched[b].dueTurn);
    if (ready.length) return ready[0];
    // 2) any other due card, weakest / newest first
    const due = pool.filter(id => isDue(id, now) && !(state.sched[id] && state.sched[id].dueTurn != null));
    if (due.length) return due.sort((a, b) => score(b) - score(a))[0];
    // 3) only stepping cards left that are waiting a few turns: show the soonest
    if (stepping.length) return stepping.sort((a, b) => state.sched[a].dueTurn - state.sched[b].dueTurn)[0];
    // 4) study ahead on request
    if (ahead && pool.length) return pool.sort((a, b) => score(b) - score(a))[0];
    return null;
  }

  function gradeCard(id, g) {
    const now = Date.now();
    state.log.push({ id, t: now, g, src: 'smart' });
    state.turn++;
    const T = state.turn;
    const m = mastery(groupLogs()[id], now);
    const s = Object.assign({ streak: 0, interval: 0 }, state.sched[id] || {});
    s.t = now;
    if (g === 0) {                       // Again: back in ~3 cards
      s.streak = 0; s.dueTurn = T + 3; s.dueTime = 0;
    } else if (g < 0.6) {                // Hard: back in ~6 cards
      s.streak = 0; s.dueTurn = T + 6; s.dueTime = 0;
    } else if (g < 1) {                  // Good
      s.streak++;
      if (s.streak >= 2 || m >= LEARNED) {
        s.interval = s.interval ? Math.min(s.interval * 2, 4 * DAY) : 10 * HOUR;
        s.dueTurn = null; s.dueTime = now + s.interval;
      } else {
        s.dueTurn = T + 10; s.dueTime = 0;
      }
    } else {                             // Easy: done for a while
      s.streak += 2;
      s.interval = s.interval ? Math.min(s.interval * 3, 5 * DAY) : DAY;
      s.dueTurn = null; s.dueTime = now + s.interval;
    }
    state.sched[id] = s;
    state.smart.lastId = id;
    state.smart.current = null;
    save();
  }

  let studyAhead = false;

  function viewSmart() {
    const now = Date.now();
    let id = state.smart.current;
    if (!id || !state.topics.includes(BY_ID[id].topic)) {
      id = pickNext(now, studyAhead);
      state.smart.current = id;
      save();
    }
    const c = smartCounts(now);
    const counts = `<div class="counts small">
        <span><b class="c-due">${c.due}</b> due</span><span><b class="c-new">${c.new}</b> new</span>
        <span><b class="c-learning">${c.learning}</b> learning</span><span><b class="c-learned">${c.learned}</b> learned</span></div>`;
    app().innerHTML = `<h1>Smart Review</h1><div id="tp"></div>
      <div class="progress-line">${counts}<span>Mastery ${pct(c.avg)}</span></div>
      <div class="bar" style="margin-bottom:14px"><span class="s-learned" style="width:${100 * c.learned / c.total}%"></span><span class="s-learning" style="width:${100 * c.learning / c.total}%"></span></div>
      <div id="card"></div><div id="ctl"></div>`;
    $('#tp').appendChild(topicPicker(() => { state.smart.current = null; viewSmart(); }));

    if (!id) {
      const waits = topicIds().map(x => state.sched[x] && state.sched[x].dueTime).filter(Boolean);
      const next = waits.length ? Math.min(...waits) - now : 0;
      $('#card').innerHTML = `<div class="panel empty"><div class="big-emoji">✅</div><h2>All caught up!</h2>
        <p class="muted">Every card in these topics is scheduled for later${next > 0 ? ` — the next one is due in about <b>${fmtIn(next)}</b>` : ''}.</p>
        <div class="row" style="justify-content:center"><button class="btn primary" id="ahead">Keep studying anyway (weakest cards first)</button>
        <a class="btn" href="#/quiz">Take a quiz</a></div></div>`;
      $('#ahead').onclick = () => { studyAhead = true; viewSmart(); };
      keyHandler = null;
      return;
    }

    const q = BY_ID[id];
    const by = groupLogs();
    const m = mastery(by[id], now);
    const seen = (by[id] || []).length;
    const paintCtl = back => {
      if (!back) {
        $('#ctl').innerHTML = `<div class="controls"><button class="btn primary big" id="show">Show answer <span class="kbd">Space</span></button></div>
          <p class="center small muted">${seen ? `Seen ${seen}× · mastery ${pct(m)}` : 'New card'}</p>`;
        $('#show').onclick = () => card.flip();
      } else {
        $('#ctl').innerHTML = '<p class="center small muted" style="margin:14px 0 0">How well did you know it?</p><div class="grade-btns">' +
          GRADES.map((gr, i) => `<button class="btn ${gr.key}" data-g="${i}">${gr.label} <small>${gr.help} · ${i + 1}</small></button>`).join('') + '</div>';
        $('#ctl').querySelectorAll('[data-g]').forEach(b => { b.onclick = () => answer(+b.dataset.g); });
      }
    };
    const answer = i => { gradeCard(id, GRADES[i].g); viewSmart(); };
    const card = mountCard($('#card'), q, false, paintCtl);
    paintCtl(false);
    keyHandler = e => {
      if (e.key === ' ') { e.preventDefault(); card.flip(); }
      else if (card.isBack() && /^[1-4]$/.test(e.key)) answer(+e.key - 1);
    };
  }

  // ---------------- Quiz ----------------
  function scoreQuestion(q, ans) {
    if (q.type === 'single') return ans != null && q.correct.includes(ans) ? 1 : 0;
    if (q.type === 'multi') {
      const k = q.correct.length;
      let s = 0;
      for (const i of ans || []) s += q.correct.includes(i) ? 1 / k : -1 / k;
      return Math.max(0, Math.min(1, Math.round(s * 1000) / 1000));
    }
    const a = ans || [];
    return q.answers.filter((x, i) => a[i] === x).length / q.answers.length;
  }
  const answered = (q, a) => q.type === 'match' ? Array.isArray(a) && a.some(x => x != null && x >= 0) :
    q.type === 'multi' ? Array.isArray(a) && a.length > 0 : a != null;

  function startQuiz(qids) {
    const optOrder = {}, choiceOrder = {};
    for (const id of qids) {
      const q = BY_ID[id];
      if (q.type === 'match') choiceOrder[id] = shuffle(range(q.choices.length));
      else optOrder[id] = fixedOrder(q) ? range(q.options.length) : shuffle(range(q.options.length));
    }
    state.quizCur = { id: 'qz' + Date.now().toString(36), t: Date.now(), qids, optOrder, choiceOrder, answers: {}, pos: 0 };
    save();
    location.hash = '#/quiz/take';
  }

  function viewQuizHome() {
    const ids = topicIds();
    const past = state.quizzes.slice().reverse();
    app().innerHTML = `<h1>Practice Quiz</h1>
      ${state.quizCur ? `<div class="panel"><h3>You have a quiz in progress</h3>
        <p class="muted">${Object.keys(state.quizCur.answers).filter(k => answered(BY_ID[k], state.quizCur.answers[k])).length} of ${state.quizCur.qids.length} answered · started ${fmtDate(state.quizCur.t)}</p>
        <div class="row"><a class="btn primary" href="#/quiz/take">Resume quiz</a><button class="btn danger" id="discard">Discard it</button></div></div>` : ''}
      <div class="panel"><h3>New quiz</h3><div id="tp"></div>
        <p class="opts-row"><span class="muted">How many questions?</span><br>
        ${[10, 20, 30].filter(n => n < ids.length).map((n, i) => `<label><input type="radio" name="n" value="${n}" ${i === 1 || (i === 0 && ids.length <= 20) ? 'checked' : ''}> ${n}</label>`).join('')}
        <label><input type="radio" name="n" value="all"> All ${ids.length}</label></p>
        <p class="small muted">Questions and answer choices are shuffled. Multi-answer and matching questions get partial credit like on Moodle.</p>
        <button class="btn primary big" id="start">Start quiz</button></div>
      <div class="panel"><h3>Past quizzes</h3>
        ${past.length ? `<table class="list"><thead><tr><th>When</th><th>Topics</th><th>Questions</th><th>Score</th><th></th></tr></thead><tbody>
          ${past.map(z => `<tr><td>${fmtDate(z.t)}</td><td class="small">${esc(z.topics.join(', '))}</td><td>${z.qids.length}</td>
            <td><b>${pct(z.total / z.qids.length)}</b></td><td><a href="#/quiz/result/${esc(z.id)}">Review</a></td></tr>`).join('')}
          </tbody></table>` : '<p class="muted">None yet.</p>'}</div>`;
    $('#tp').appendChild(topicPicker(viewQuizHome));
    if (!$('input[name=n]:checked')) $('input[name=n]').checked = true;
    $('#start').onclick = () => {
      if (state.quizCur && !confirm('Start a new quiz? The one in progress will be thrown away.')) return;
      const v = $('input[name=n]:checked').value;
      const all = shuffle(topicIds());
      startQuiz(v === 'all' ? all : all.slice(0, +v));
    };
    const d = $('#discard');
    if (d) d.onclick = () => { if (confirm('Throw away the quiz in progress?')) { state.quizCur = null; save(); viewQuizHome(); } };
  }

  function quizInputs(q, z) {
    const a = z.answers[q.id];
    if (q.type === 'match') {
      const order = z.choiceOrder[q.id];
      return '<div class="answers">' + q.prompts.map((p, i) => `<div class="match-row"><div>${p}</div>
        <select data-row="${i}" aria-label="Answer for item ${i + 1}"><option value="-1">Choose…</option>
        ${order.map(ci => `<option value="${ci}" ${a && a[i] === ci ? 'selected' : ''}>${q.choices[ci]}</option>`).join('')}</select></div>`).join('') + '</div>';
    }
    const order = z.optOrder[q.id];
    const multi = q.type === 'multi';
    return '<div class="answers">' + order.map((oi, k) => {
      const on = multi ? (a || []).includes(oi) : a === oi;
      return `<label class="opt ${on ? 'checked' : ''}"><input type="${multi ? 'checkbox' : 'radio'}" name="ans" value="${oi}" ${on ? 'checked' : ''}>
        <span class="letter"><b>${LETTERS[k]}.</b></span><div>${q.options[oi]}</div></label>`;
    }).join('') + '</div>';
  }

  function viewQuizTake() {
    const z = state.quizCur;
    if (!z) { location.hash = '#/quiz'; return; }
    const q = BY_ID[z.qids[z.pos]];
    const nAns = z.qids.filter(id => answered(BY_ID[id], z.answers[id])).length;
    app().innerHTML = `<h1>Practice Quiz</h1>
      <div class="progress-line"><span>Question <b>${z.pos + 1}</b> of ${z.qids.length}</span><span>${nAns} answered</span></div>
      <div class="qnav">${z.qids.map((id, i) => `<button type="button" data-i="${i}" class="${answered(BY_ID[id], z.answers[id]) ? 'answered' : ''} ${i === z.pos ? 'current' : ''}" aria-label="Question ${i + 1}">${i + 1}</button>`).join('')}</div>
      <div class="panel" style="margin-top:12px">
        <div class="qmeta"><span class="face-label">Question ${z.pos + 1}</span><span class="chip">${esc(q.topic)}</span></div>
        <div class="qtext">${q.html}</div>${hintFor(q)}
        <form id="qform">${quizInputs(q, z)}</form></div>
      <div class="row spread">
        <button class="btn" id="prev" ${z.pos === 0 ? 'disabled' : ''}>← Previous</button>
        <button class="btn primary" id="finish">Finish &amp; grade</button>
        <button class="btn ${z.pos < z.qids.length - 1 ? 'primary' : ''}" id="next" ${z.pos >= z.qids.length - 1 ? 'disabled' : ''}>Next →</button></div>`;
    const form = $('#qform');
    form.addEventListener('change', () => {
      if (q.type === 'match') {
        z.answers[q.id] = [...form.querySelectorAll('select')].map(s => +s.value);
      } else if (q.type === 'multi') {
        z.answers[q.id] = [...form.querySelectorAll('input:checked')].map(i => +i.value);
      } else {
        const c = form.querySelector('input:checked');
        z.answers[q.id] = c ? +c.value : null;
      }
      form.querySelectorAll('label.opt').forEach(l => l.classList.toggle('checked', l.querySelector('input').checked));
      save();
      const b = document.querySelector(`.qnav [data-i="${z.pos}"]`);
      if (b) b.classList.toggle('answered', answered(q, z.answers[q.id]));
      document.querySelector('.progress-line span:last-child').textContent =
        z.qids.filter(id => answered(BY_ID[id], z.answers[id])).length + ' answered';
    });
    const go = i => { if (i >= 0 && i < z.qids.length) { z.pos = i; save(); viewQuizTake(); window.scrollTo(0, 0); } };
    $('#prev').onclick = () => go(z.pos - 1);
    $('#next').onclick = () => go(z.pos + 1);
    document.querySelector('.qnav').onclick = e => { const b = e.target.closest('[data-i]'); if (b) go(+b.dataset.i); };
    $('#finish').onclick = () => {
      const left = z.qids.filter(id => !answered(BY_ID[id], z.answers[id])).length;
      if (!confirm(left ? `You have ${left} unanswered question${left > 1 ? 's' : ''}. Finish and grade anyway?` : 'Finish and grade this quiz?')) return;
      finishQuiz();
    };
    keyHandler = e => {
      if (e.target && /^(SELECT|INPUT)$/.test(e.target.tagName) && e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      if (e.key === 'ArrowRight' && !(e.target && e.target.tagName === 'SELECT')) go(z.pos + 1);
      else if (e.key === 'ArrowLeft' && !(e.target && e.target.tagName === 'SELECT')) go(z.pos - 1);
    };
  }

  function finishQuiz() {
    const z = state.quizCur;
    const now = Date.now();
    const scores = z.qids.map(id => scoreQuestion(BY_ID[id], z.answers[id]));
    const total = scores.reduce((a, b) => a + b, 0);
    const topics = TOPICS.filter(t => z.qids.some(id => BY_ID[id].topic === t));
    state.quizzes.push({ id: z.id, t: now, qids: z.qids, answers: z.answers, optOrder: z.optOrder, choiceOrder: z.choiceOrder, scores, total, topics });
    z.qids.forEach((id, i) => {
      // answered questions feed Smart Review; missed ones become due right away
      if (answered(BY_ID[id], z.answers[id])) state.log.push({ id, t: now + i, g: scores[i], src: 'quiz' });
      if (scores[i] < 0.999) state.sched[id] = Object.assign({}, state.sched[id], { dueTurn: state.turn, dueTime: 0, streak: 0, t: now });
    });
    state.quizCur = null;
    save();
    location.hash = '#/quiz/result/' + z.id;
  }

  function reviewQuestion(q, a, sc, z) {
    let body;
    if (q.type === 'match') {
      body = '<table class="pairs"><thead><tr><th>Item</th><th>Your answer</th><th>Correct</th></tr></thead><tbody>' +
        q.prompts.map((p, i) => {
          const mine = a && a[i] != null && a[i] >= 0 ? a[i] : null;
          const ok = mine === q.answers[i];
          return `<tr><td>${p}</td><td class="ans ${ok ? '' : 'no'}">${mine == null ? '<span class="muted">—</span>' : q.choices[mine]}</td><td class="ans">${q.choices[q.answers[i]]}</td></tr>`;
        }).join('') + '</tbody></table>';
    } else {
      const order = (z.optOrder && z.optOrder[q.id]) || range(q.options.length);
      const picked = q.type === 'multi' ? (a || []) : (a == null ? [] : [a]);
      body = '<ol class="opts">' + order.map((oi, k) => {
        const ok = q.correct.includes(oi), mine = picked.includes(oi);
        const cls = ok ? 'correct' : mine ? 'wrong' : 'dim';
        const mark = mine && ok ? '<span class="mark ok">✓ your answer</span>' : mine ? '<span class="mark no">✗ your answer</span>' : ok ? '<span class="mark ok">correct answer</span>' : '';
        return `<li class="${cls}"><span class="letter">${LETTERS[k]}.</span><div>${q.options[oi]}</div>${mark}</li>`;
      }).join('') + '</ol>';
      if (!picked.length) body = '<p class="small" style="color:var(--bad)">Not answered.</p>' + body;
    }
    const cls = sc >= 0.999 ? 'ok' : sc > 0 ? 'part' : 'no';
    return `<div class="qmeta"><span class="chip">${qLabel(q)}</span><span class="score-badge ${cls}">${sc >= 0.999 ? 'Correct' : sc > 0 ? 'Partly correct · ' + pct(sc) : 'Incorrect'}</span></div>
      <div class="qtext">${q.html}</div>${body}`;
  }

  function viewQuizResult(id) {
    const z = state.quizzes.find(x => x.id === id);
    if (!z) { app().innerHTML = '<div class="panel">That quiz was not found. <a href="#/quiz">Back to quizzes</a></div>'; return; }
    const perTopic = z.topics.map(t => {
      const idx = z.qids.map((qid, i) => i).filter(i => BY_ID[z.qids[i]].topic === t);
      const s = idx.reduce((a, i) => a + z.scores[i], 0);
      return `<tr><td>${esc(t)}</td><td>${Math.round(s * 10) / 10} / ${idx.length}</td><td><b>${pct(s / idx.length)}</b></td></tr>`;
    }).join('');
    const missed = z.qids.filter((qid, i) => z.scores[i] < 0.999);
    const p = z.total / z.qids.length;
    app().innerHTML = `<h1>Quiz results</h1>
      <div class="panel"><div class="row spread"><div><div class="score-big" style="color:${p >= .8 ? 'var(--good)' : p >= .6 ? 'var(--warn)' : 'var(--bad)'}">${pct(p)}</div>
        <div class="muted">${Math.round(z.total * 100) / 100} out of ${z.qids.length} points · ${fmtDate(z.t)}</div></div>
        <table class="list" style="max-width:380px"><thead><tr><th>Topic</th><th>Points</th><th>Score</th></tr></thead><tbody>${perTopic}</tbody></table></div>
        <div class="row" style="margin-top:14px">
          ${missed.length ? `<button class="btn primary" id="retry">Retry the ${missed.length} I missed</button>` : ''}
          <a class="btn" href="#/quiz">New quiz</a><a class="btn" href="#/smart">Smart Review</a></div>
        ${missed.length ? '<p class="small muted" style="margin-bottom:0">Questions you missed were added to the front of Smart Review.</p>' : ''}</div>
      <div class="panel"><h2 style="margin-top:0">Review answers</h2>
        <div class="qnav">${z.qids.map((qid, i) => `<button type="button" data-j="${i}" class="${z.scores[i] >= .999 ? 's-ok' : z.scores[i] > 0 ? 's-part' : 's-no'}">${i + 1}</button>`).join('')}</div>
        ${z.qids.map((qid, i) => `<div class="review-item" id="rv-${i}"><div class="muted small">Question ${i + 1}</div>${reviewQuestion(BY_ID[qid], z.answers[qid], z.scores[i], z)}</div>`).join('')}</div>`;
    const r = $('#retry');
    if (r) r.onclick = () => {
      if (state.quizCur && !confirm('Start a new quiz? The one in progress will be thrown away.')) return;
      startQuiz(shuffle(missed));
    };
    document.querySelector('.qnav').onclick = e => {
      const b = e.target.closest('[data-j]');
      if (b) document.getElementById('rv-' + b.dataset.j).scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
  }

  // ---------------- Progress / data ----------------
  function viewProgress() {
    const now = Date.now();
    const by = groupLogs();
    const topicRows = TOPICS.map(t => {
      const ids = BANK.filter(q => q.topic === t).map(q => q.id);
      const s = topicSummary(ids, by, now);
      return `<div class="topic-row"><div class="row spread"><b>${esc(t)}</b><span class="small muted">mastery ${pct(s.avg)} · ${s.learned} learned · ${s.learning} learning · ${s.new} new</span></div>
        <div class="bar"><span class="s-learned" style="width:${100 * s.learned / s.total}%"></span><span class="s-learning" style="width:${100 * s.learning / s.total}%"></span></div></div>`;
    }).join('');
    const weak = BANK.map(q => ({ q, m: mastery(by[q.id], now), n: (by[q.id] || []).length }))
      .filter(x => x.m != null).sort((a, b) => a.m - b.m).slice(0, 10);
    const totalAnswers = state.log.length;
    app().innerHTML = `<h1>My Progress</h1>
      <div class="panel"><h2 style="margin-top:0">By topic</h2>${topicRows}
        <p class="small muted">${totalAnswers} answers recorded. Mastery is a weighted average of your answers to each card where recent answers count most, and old answers slowly fade.</p></div>
      <div class="panel"><h2 style="margin-top:0">Weakest cards</h2>
        ${weak.length ? `<table class="list"><thead><tr><th>Card</th><th>Question</th><th>Seen</th><th>Mastery</th></tr></thead><tbody>
          ${weak.map(x => `<tr><td class="small" style="white-space:nowrap">${qLabel(x.q)}</td><td class="small">${esc(stripTags(x.q.html).slice(0, 90))}${stripTags(x.q.html).length > 90 ? '…' : ''}</td><td>${x.n}×</td><td><b>${pct(x.m)}</b></td></tr>`).join('')}
          </tbody></table>` : '<p class="muted">Study some cards first.</p>'}</div>
      <div class="panel"><h2 style="margin-top:0">Saving &amp; backups</h2>
        <p>${storeMode === 'local'
          ? 'Your progress is saved <b>in this web browser on this device</b>. It stays when you close the page, but not if you clear your browsing data or switch browsers/devices.'
          : 'Your progress is saved <b>on this computer</b> (in the <code>progress</code> folder next to the Start file) and also in this browser.'}
          Use <b>Export</b> to keep a backup file or move your progress to another device, then <b>Import</b> it there.</p>
        <div class="row"><button class="btn" id="export">⬇ Export progress</button>
          <label class="btn">⬆ Import progress<input type="file" id="import" accept=".json,application/json" hidden></label>
          <button class="btn danger" id="reset">Reset all progress</button></div></div>`;
    $('#export').onclick = () => {
      const blob = new Blob([JSON.stringify(state, null, 1)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'biochem2-progress-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    $('#import').onchange = e => {
      const f = e.target.files[0];
      if (!f) return;
      f.text().then(txt => {
        const data = normalize(JSON.parse(txt));
        state = merge(state, data);
        save();
        alert('Imported! Your progress was combined with the file.');
        viewProgress();
      }).catch(() => alert("Sorry, that file couldn't be read as a progress backup."));
    };
    $('#reset').onclick = () => {
      if (!confirm('Erase ALL flashcard, smart review and quiz progress? This cannot be undone.')) return;
      const topics = state.topics;
      state = blankState();
      state.topics = topics;
      state.resetAt = Date.now();
      save();
      viewProgress();
    };
  }

  // =====================================================================
  // Router
  // =====================================================================
  function route() {
    keyHandler = null;
    const h = (location.hash || '#/').slice(1);
    const parts = h.split('/').filter(Boolean);
    const top = parts[0] || 'home';
    if (top !== 'smart') studyAhead = false;
    document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === top));
    if (!BANK.length) { app().innerHTML = '<div class="panel">The question file (data/questions.js) is missing.</div>'; return; }
    if (top === 'flashcards') viewFlashcards();
    else if (top === 'smart') viewSmart();
    else if (top === 'quiz' && parts[1] === 'take') viewQuizTake();
    else if (top === 'quiz' && parts[1] === 'result') viewQuizResult(parts[2]);
    else if (top === 'quiz') viewQuizHome();
    else if (top === 'progress') viewProgress();
    else viewHome();
    window.scrollTo(0, 0);
  }

  document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target && e.target.tagName === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) {
      if (!e.target.classList.contains('flashcard')) return;   // let buttons work normally
    }
    if (keyHandler) keyHandler(e);
  });
  window.addEventListener('hashchange', route);

  // Keep several open tabs in step (same browser).
  window.addEventListener('storage', e => {
    if (e.key !== LS_KEY || !e.newValue) return;
    try { state = merge(state, normalize(JSON.parse(e.newValue))); } catch (err) { return; }
    if (!/^#\/quiz\/take/.test(location.hash)) route();
  });

  async function init() {
    state = loadLocal();
    if (/^https?:$/.test(location.protocol)) {
      try {
        const ctl = window.AbortController ? new AbortController() : null;
        const timer = setTimeout(() => ctl && ctl.abort(), 2500);
        const r = await fetch('api/progress', { cache: 'no-store', signal: ctl ? ctl.signal : undefined });
        clearTimeout(timer);
        const ct = r.headers.get('content-type') || '';
        if (r.ok && ct.includes('application/json')) {
          const srv = await r.json();
          storeMode = 'server';
          if (srv) state = merge(normalize(srv), state);
          save();
        }
      } catch (e) { /* static hosting: browser storage only */ }
    }
    updateBadge();
    route();
  }

  // exposed for testing in the browser console
  window.BiochemReview = { mastery, scoreQuestion, pickNext, gradeCard, fixedOrder, merge, normalize, blankState,
    get state() { return state; }, set state(s) { state = s; } };
  init();
})();
