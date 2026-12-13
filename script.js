'use strict';
document.documentElement.classList.add('js');
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');

/* ------------------------------------------------------------------
   Theme toggle & scroll progress indicator
------------------------------------------------------------------ */
(function chrome() {
  const root = document.documentElement;
  const btn = $('#themeBtn');
  try {
    const saved = localStorage.getItem('weft-theme');
    if (saved === 'light' || saved === 'dark') root.setAttribute('data-theme', saved);
  } catch {}
  if (btn) {
    btn.addEventListener('click', () => {
      const sysDark = matchMedia('(prefers-color-scheme:dark)').matches;
      const cur = root.getAttribute('data-theme') || (sysDark ? 'dark' : 'light');
      const next = cur === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      try { localStorage.setItem('weft-theme', next); } catch {}
      dispatchEvent(new CustomEvent('weft:theme'));
    });
  }
  function updateProgress() {
    const max = document.documentElement.scrollHeight - innerHeight;
    const p = max > 0 ? Math.min(1, Math.max(0, scrollY / max)) : 0;
    root.style.setProperty('--scroll-p', p.toFixed(4));
  }
  addEventListener('scroll', updateProgress, { passive: true });
  addEventListener('resize', updateProgress);
  updateProgress();

  $$('.btn-apk').forEach((link) => {
    let resetTimer = null;
    link.addEventListener('click', () => {
      const meta = $('.apk-meta', link);
      link.classList.remove('is-started');
      void link.offsetWidth;
      link.classList.add('is-started');
      if (meta) meta.textContent = '✓ Started';
      clearTimeout(resetTimer);
      resetTimer = setTimeout(() => {
        link.classList.remove('is-started');
        if (meta) meta.textContent = meta.dataset.default || '46.3 MB';
      }, 2800);
    });
  });
})();

/* ------------------------------------------------------------------
   The engine. A tiny version of what the real project will implement.
   - every edit is an operation with a hybrid logical clock stamp
   - each field keeps the operation with the highest stamp
   - operations can arrive twice, late or in any order
------------------------------------------------------------------ */
const cmp = (a, b) => a.wall - b.wall || a.c - b.c || (a.dev < b.dev ? -1 : a.dev > b.dev ? 1 : 0);

class Replica {
  constructor(dev, phys) {
    this.dev = dev;
    this.phys = phys; // function returning this device's clock, in ms
    this.hlc = { wall: 0, c: 0 };
    this.items = new Map();
    this.seen = new Set();
    this.outbox = [];
    this.n = 0;
    this.cursor = 0;
  }
  stamp() {
    const p = this.phys();
    this.hlc = p > this.hlc.wall ? { wall: p, c: 0 } : { wall: this.hlc.wall, c: this.hlc.c + 1 };
    return { wall: this.hlc.wall, c: this.hlc.c, dev: this.dev };
  }
  observe(h) {
    const p = this.phys();
    const wall = Math.max(p, this.hlc.wall, h.wall);
    let c = 0;
    if (wall === this.hlc.wall && wall === h.wall) c = Math.max(this.hlc.c, h.c) + 1;
    else if (wall === this.hlc.wall) c = this.hlc.c + 1;
    else if (wall === h.wall) c = h.c + 1;
    this.hlc = { wall, c };
  }
  edit(item, field, value) {
    const op = { id: this.dev + ':' + String(++this.n).padStart(4, '0'), item, field, value, hlc: this.stamp() };
    this.write(op);
    this.outbox.push(op);
    return op;
  }
  receive(op) {
    if (this.seen.has(op.id)) return { status: 'duplicate', op };
    this.observe(op.hlc);
    return this.write(op);
  }
  write(op) {
    this.seen.add(op.id);
    let it = this.items.get(op.item);
    if (!it) { it = {}; this.items.set(op.item, it); }
    const cur = it[op.field];
    if (!cur) { it[op.field] = { v: op.value, h: op.hlc, id: op.id }; return { status: 'added', op }; }
    if (cmp(op.hlc, cur.h) > 0) {
      it[op.field] = { v: op.value, h: op.hlc, id: op.id };
      return { status: 'took', op, prev: cur };
    }
    return { status: 'kept', op, cur };
  }
  snapshot() {
    return JSON.stringify([...this.items.entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1)).map(([k, f]) =>
      [k, Object.keys(f).sort().map((n) => [n, f[n].v])]));
  }
}

/* ------------------------------------------------------------------
   Braided rail
------------------------------------------------------------------ */
(function rail() {
  const cv = $('#rail');
  if (!cv) return;
  const ctx = cv.getContext('2d');
  const secs = $$('[data-braid]');
  const cur = { gap: 0.15, weave: 0.85 };
  const tgt = { gap: 0.15, weave: 0.85 };
  let W = 0, H = 0, colors = {}, lastScroll = scrollY, vel = 0;
  const LAMBDA = 170;

  function readColors() {
    const s = getComputedStyle(document.documentElement);
    const g = (n) => s.getPropertyValue(n).trim();
    colors = { a: g('--a'), b: g('--b'), c: g('--c'), lime: g('--lime'), ground: g('--ground'), ink: g('--ink') };
  }
  function size() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = cv.clientWidth; H = cv.clientHeight;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  function pick() {
    const mid = innerHeight * 0.5;
    let found = secs[0];
    for (const s of secs) if (s.getBoundingClientRect().top <= mid) found = s;
    const [g, w] = found.dataset.braid.split(',').map(Number);
    tgt.gap = g; tgt.weave = w;
  }
  const scale = () => Math.min(1, W / 48);
  const clampX = (x) => {
    const padX = Math.ceil(6.6 * scale()) + 1;
    return Math.max(padX, Math.min(W - padX, x));
  };
  function xAt(i, y, phase) {
    const mx = W * 0.36;
    return clampX(W / 2 + i * cur.gap * mx + cur.weave * mx * Math.sin((y / LAMBDA) * Math.PI * 2 + i * 2.094 + phase));
  }
  function strand(i, col, pass, phase) {
    const sc = scale();
    let run = [], prev = null;
    const flush = () => {
      if (run.length > 1) {
        ctx.beginPath();
        ctx.moveTo(run[0][0], run[0][1]);
        for (let k = 1; k < run.length; k++) ctx.lineTo(run[k][0], run[k][1]);
        if (pass === 1) { ctx.strokeStyle = colors.ground; ctx.lineWidth = 7 * sc; ctx.stroke(); }
        ctx.strokeStyle = col; ctx.lineWidth = 3.2 * sc; ctx.stroke();
      }
      run = [];
    };
    for (let y = -4; y <= H + 4; y += 3) {
      const ang = (y / LAMBDA) * Math.PI * 2 + i * 2.094 + phase;
      const front = cur.weave < 0.04 ? true : Math.cos(ang) >= 0;
      const inPass = front === (pass === 1);
      const pt = [xAt(i, y, phase), y];
      if (inPass) { if (!run.length && prev) run.push(prev); run.push(pt); }
      else if (run.length) { run.push(pt); flush(); }
      prev = pt;
    }
    flush();
  }
  function draw(t) {
    if (!W || !H) return;
    const sc = scale();
    ctx.clearRect(0, 0, W, H);
    ctx.lineCap = 'butt'; ctx.lineJoin = 'round';
    const dy = scrollY - lastScroll;
    lastScroll = scrollY;
    vel = vel * 0.88 + Math.min(28, Math.abs(dy)) * 0.12;
    const phase = scrollY * 0.012 + (reduceMotion ? 0 : t * 0.0004 + vel * 0.015);
    const ids = [[-1, colors.a], [0, colors.b], [1, colors.c]];
    for (const pass of [0, 1]) for (const [i, col] of ids) strand(i, col, pass, phase);
    const spacing = 150, off = (scrollY * 0.35) % spacing;
    const converge = Math.max(0, 1 - Math.min(1, cur.gap + cur.weave));
    for (let y = -off; y < H + spacing; y += spacing) {
      for (const [i, col] of ids) {
        ctx.beginPath(); ctx.arc(xAt(i, y, phase), y, 4.6 * sc, 0, 7);
        ctx.fillStyle = colors.ground; ctx.fill();
        ctx.strokeStyle = col; ctx.lineWidth = 2.4 * sc; ctx.stroke();
      }
      if (converge > 0.3) {
        ctx.globalAlpha = converge;
        ctx.beginPath(); ctx.arc(W / 2, y, (9 + (reduceMotion ? 0 : Math.sin(t * 0.003 + y * 0.02) * 1.4)) * sc, 0, 7);
        ctx.strokeStyle = colors.lime; ctx.lineWidth = 4.5 * sc; ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }
  }
  function frame(t) {
    pick();
    cur.gap += (tgt.gap - cur.gap) * 0.08;
    cur.weave += (tgt.weave - cur.weave) * 0.08;
    draw(t);
    if (!reduceMotion) requestAnimationFrame(frame);
  }
  const onResize = () => { size(); draw(0); };
  readColors(); size();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { readColors(); draw(0); });
  addEventListener('weft:theme', () => { readColors(); draw(0); });
  addEventListener('resize', onResize);
  if ('ResizeObserver' in window) new ResizeObserver(onResize).observe(cv);
  if (window.visualViewport) visualViewport.addEventListener('resize', onResize);
  if (reduceMotion) {
    const still = () => { pick(); cur.gap = tgt.gap; cur.weave = tgt.weave; draw(0); };
    addEventListener('scroll', still, { passive: true }); still();
  } else requestAnimationFrame(frame);
})();

/* ------------------------------------------------------------------
   Departure board in the hero
------------------------------------------------------------------ */
(function board() {
  const el = $('#board');
  if (!el) return;
  const rows = { a: $('[data-r=a]', el), b: $('[data-r=b]', el), s: $('[data-r=s]', el) };
  const btns = $$('.board-steps button', el);
  const states = [
    { a: ['Call Ramesh', 'OFFLINE · 3 EDITS WAITING'], b: ['Call plumber ASAP', 'OFFLINE · 2 EDITS WAITING'], s: ['—', 'WAITING'], ok: false, syncing: false, wait: 3400 },
    { a: ['Call Ramesh', 'SENDING 3 EDITS'], b: ['Call plumber ASAP', 'SENDING 2 EDITS'], s: ['—', 'RECEIVING 5 EDITS'], ok: false, syncing: true, wait: 1800 },
    { a: ['Call plumber ASAP', 'IN SYNC'], b: ['Call plumber ASAP', 'IN SYNC'], s: ['Call plumber ASAP', '5 EDITS MERGED'], ok: true, syncing: false, wait: 4200 },
  ];
  function set(span, text, ok) {
    if (span.textContent === text && span.classList.contains('ok') === ok) return;
    span.textContent = text;
    span.classList.toggle('ok', ok);
    if (!reduceMotion) { span.classList.remove('flip'); void span.offsetWidth; span.classList.add('flip'); }
  }
  let k = 0, timer = null;
  function showStage(idx) {
    k = idx;
    const st = states[k];
    for (const key in rows) {
      set($('[data-f=title]', rows[key]), st[key][0], st.ok);
      set($('[data-f=status]', rows[key]), st[key][1], st.ok);
    }
    el.classList.toggle('is-syncing', !!st.syncing);
    el.classList.toggle('is-synced', !!st.ok);
    btns.forEach((b, i) => b.classList.toggle('on', i === k));
  }
  function schedule() {
    clearTimeout(timer);
    if (!reduceMotion) timer = setTimeout(() => { showStage((k + 1) % states.length); schedule(); }, states[k].wait);
  }
  btns.forEach((b) => b.addEventListener('click', () => {
    showStage(+b.dataset.stage);
    schedule();
  }));
  showStage(0);
  schedule();
})();

/* ------------------------------------------------------------------
   Clock skew demo, powered by the same engine
------------------------------------------------------------------ */
(function skew() {
  const range = $('#skewRange');
  if (!range) return;
  const out = $('#skewOut');
  const presets = $$('.skew-presets button');
  const A = 43200; // 12:00:00 in seconds
  const fmtSec = (s) => pad(Math.floor(s / 3600)) + ':' + pad(Math.floor((s % 3600) / 60)) + ':' + pad(s % 60);
  let prevPlain = null;
  function update() {
    const n = +range.value;
    out.textContent = n === 0 ? 'exactly right' : n + (n === 1 ? ' minute behind' : ' minutes behind');
    presets.forEach((b) => b.classList.toggle('on', +b.dataset.val === n));

    const aOp = { id: 'A:0001', item: 't', field: 'title', value: 'Call Ramesh', hlc: { wall: A * 1000, c: 0, dev: 'A' } };
    let nowB = 0;
    const B = new Replica('B', () => nowB * 1000);
    nowB = A + 10 - n * 60; B.receive(aOp);
    nowB = A + 30 - n * 60;
    const bOp = B.edit('t', 'title', 'Call Ramesh at 5');

    const bPlain = A + 30 - n * 60;
    const plainBWins = bPlain > A;
    const hlcBWins = cmp(bOp.hlc, aOp.hlc) > 0;

    $('#naiveStamps').innerHTML = 'A stamped ' + fmtSec(A) + '<br>B stamped ' + fmtSec(bPlain);
    $('#hlcStamps').innerHTML = 'A stamped ' + fmtSec(A) + '.0<br>B stamped ' + fmtSec(Math.floor(bOp.hlc.wall / 1000)) + '.' + bOp.hlc.c;

    const show = (id, box, wins, pulse) => {
      $(id).innerHTML = wins
        ? '<span class="tag">Correct</span>“Call Ramesh at 5” wins.'
        : '<span class="tag">Lost edit</span>“Call Ramesh” wins and B’s newest edit disappears.';
      const el = $(box);
      el.className = 'verdict ' + (wins ? 'good' : 'bad');
      if (pulse && !reduceMotion) { void el.offsetWidth; el.classList.add('pulse'); }
    };
    const flipped = prevPlain !== null && prevPlain !== plainBWins;
    prevPlain = plainBWins;
    show('#naiveResult', '#vNaive', plainBWins, flipped);
    show('#hlcResult', '#vHlc', hlcBWins, false);
  }
  range.addEventListener('input', update);
  presets.forEach((b) => b.addEventListener('click', () => { range.value = b.dataset.val; update(); }));
  update();
})();

/* ------------------------------------------------------------------
   Live merge playground
------------------------------------------------------------------ */
(function playground() {
  const root = $('#play');
  if (!root) return;
  const logEl = $('#log');
  let reps, online, server, lines, nextId = 4, changedItems = new Set(), syncedDevs = new Set();
  const other = (d) => (d === 'A' ? 'B' : 'A');
  const fieldWord = { title: 'the name', done: 'the tick', deleted: 'whether it exists' };

  function setup() {
    server = { log: [] };
    reps = { A: new Replica('A', () => Date.now()), B: new Replica('B', () => Date.now()) };
    online = { A: true, B: true };
    lines = [];
    nextId = 4;
    changedItems = new Set();
    syncedDevs = new Set();
    [['t1', 'Buy milk'], ['t2', 'Pay electricity bill'], ['t3', 'Call plumber']].forEach(([id, title], k) => {
      const hlc = { wall: 1, c: k, dev: 'S' };
      server.log.push({ id: 'S:t' + k, item: id, field: 'title', value: title, hlc });
      server.log.push({ id: 'S:d' + k, item: id, field: 'done', value: false, hlc: { wall: 1, c: k + 10, dev: 'S' } });
    });
    for (const d of ['A', 'B']) {
      for (const op of server.log) reps[d].receive(op);
      reps[d].cursor = server.log.length;
    }
    say('', 'Both phones start online with the same three tasks.');
  }

  function say(dev, html) {
    lines.unshift({ dev, html });
    lines.length = Math.min(lines.length, 14);
    renderLog();
  }
  function renderLog() {
    logEl.innerHTML = lines.map((l) =>
      '<li>' + (l.dev ? '<i class="badge ' + l.dev.toLowerCase() + '">' + l.dev + '</i>' : '<i class="badge c">i</i>') +
      '<span class="msg">' + l.html + '</span></li>').join('');
  }
  const nameOf = (d, item) => { const t = reps[d].items.get(item); return t && t.title ? t.title.v : item; };
  function describe(op) {
    if (op.field === 'title') return 'renamed to “' + esc(op.value) + '”';
    if (op.field === 'done') return op.value ? 'ticked it' : 'unticked it';
    return 'deleted it';
  }

  function sync(d) {
    if (!online[d]) return;
    const r = reps[d];
    const unsynced = new Set(r.outbox.map((o) => o.id));
    const hadEditsOn = new Set(r.outbox.map((o) => o.item));
    for (const op of r.outbox) if (!server.log.some((x) => x.id === op.id)) server.log.push(op);
    r.outbox = [];
    while (r.cursor < server.log.length) {
      const op = server.log[r.cursor++];
      const res = r.receive(op);
      if (res.status === 'duplicate') continue;
      changedItems.add(d + ':' + op.item);
      syncedDevs.add(d);
      const author = op.hlc.dev;
      const title = esc(nameOf(d, op.item));
      if (op.field === 'deleted' && op.value) {
        say(d, hadEditsOn.has(op.item)
          ? '<span class="conf">Conflict</span> ' + author + ' deleted “' + title + '” while ' + d + ' edited it. The task stays deleted, and the edit stays in the log.'
          : d + ' received ' + author + '’s edit: deleted “' + title + '”. It disappears on every device.');
        continue;
      }
      if (res.status === 'added') {
        if (op.field === 'title') say(d, d + ' received new task “' + title + '” from ' + author + '.');
        continue;
      }
      const mine = res.status === 'took' ? res.prev : res.cur;
      if (mine && unsynced.has(mine.id) && mine.v !== op.value) {
        const win = res.status === 'took' ? author : d;
        const winVal = res.status === 'took' ? op.value : mine.v;
        say(d, '<span class="conf">Conflict</span> ' + d + ' and ' + author + ' both changed ' + fieldWord[op.field] +
          ' of “' + title + '”. ' + win + '’s edit is later, so ' + (op.field === 'title' ? '“' + esc(winVal) + '”' : 'that edit') + ' wins on every device.');
      } else if (res.status === 'took') {
        say(d, d + ' received ' + author + '’s edit: ' + describe(op) + '.');
      }
    }
  }
  function syncAll() { sync('A'); sync('B'); sync('A'); }

  function phoneHTML(dev) {
    const r = reps[dev];
    const items = [...r.items.entries()].filter(([, f]) => !(f.deleted && f.deleted.v));
    const cls = 'pphone' + (!online[dev] ? ' offline' : '') + (syncedDevs.has(dev) ? ' synced-glow' : '');
    return '<section class="' + cls + '" data-dev="' + dev + '" aria-label="Phone ' + dev + '">' +
      '<div class="phead"><i class="badge ' + dev.toLowerCase() + '">' + dev + '</i><strong>Phone ' + dev + '</strong>' +
      '<button type="button" class="air" aria-pressed="' + !online[dev] + '">Airplane mode: ' + (online[dev] ? 'off' : 'on') + '</button></div>' +
      '<ul class="tasks">' + items.map(([id, f]) => {
        const isDone = !!(f.done && f.done.v);
        const rowCls = changedItems.has(dev + ':' + id) ? ' class="flash"' : '';
        return '<li' + rowCls + '><input type="checkbox" data-id="' + id + '"' + (isDone ? ' checked' : '') + ' aria-label="Done">' +
          '<input class="title' + (isDone ? ' done-text' : '') + '" type="text" data-id="' + id + '" value="' + esc(f.title ? f.title.v : '') + '" aria-label="Task name">' +
          '<button type="button" class="del" data-id="' + id + '" aria-label="Delete task">✕</button></li>';
      }).join('') + '</ul>' +
      '<form class="add-row" data-dev="' + dev + '"><input type="text" placeholder="Add task on ' + dev + '…" aria-label="New task on Phone ' + dev + '"><button type="submit">+ Add</button></form>' +
      '<p class="sub">' + (online[dev] ? 'Connected. Edits sync at once.' : 'No signal. Edits are saved on this phone.') +
      ' Waiting to send: <b>' + r.outbox.length + '</b></p></section>';
  }
  function render() {
    const active = document.activeElement;
    const keep = active && active.classList && active.classList.contains('air') ? active.closest('.pphone').dataset.dev : null;
    root.innerHTML = phoneHTML('A') + phoneHTML('B');
    changedItems.clear();
    if (syncedDevs.size) {
      const clearGlow = [...syncedDevs];
      syncedDevs.clear();
      setTimeout(() => clearGlow.forEach((d) => { const p = $('.pphone[data-dev=' + d + ']', root); if (p) p.classList.remove('synced-glow'); }), 750);
    }
    if (keep) { const b = $('.pphone[data-dev=' + keep + '] .air', root); if (b) b.focus(); }
  }
  function afterEdit(dev) { sync(dev); syncAll(); render(); }

  root.addEventListener('submit', (e) => {
    const form = e.target.closest('.add-row');
    if (!form) return;
    e.preventDefault();
    const dev = form.dataset.dev;
    const inp = $('input', form);
    const val = inp.value.trim();
    if (!val) return;
    const id = 't' + (nextId++);
    reps[dev].edit(id, 'title', val);
    reps[dev].edit(id, 'done', false);
    if (!online[dev]) say(dev, dev + ' added “' + esc(val) + '” offline. Waiting for signal.');
    afterEdit(dev);
  });

  root.addEventListener('change', (e) => {
    if (e.target.closest('.add-row')) return;
    const dev = e.target.closest('.pphone')?.dataset.dev;
    const id = e.target.dataset.id;
    if (!dev || !id) return;
    if (e.target.type === 'checkbox') reps[dev].edit(id, 'done', e.target.checked);
    else {
      const v = e.target.value.trim();
      const cur = reps[dev].items.get(id).title.v;
      if (!v || v === cur) { render(); return; }
      reps[dev].edit(id, 'title', v);
    }
    if (!online[dev]) say(dev, dev + ' saved an edit on the phone. It is waiting for signal.');
    afterEdit(dev);
  });
  root.addEventListener('click', (e) => {
    const dev = e.target.closest('.pphone')?.dataset.dev;
    if (!dev) return;
    if (e.target.classList.contains('del')) {
      reps[dev].edit(e.target.dataset.id, 'deleted', true);
      if (!online[dev]) say(dev, dev + ' deleted a task offline. It is waiting for signal.');
      afterEdit(dev);
    } else if (e.target.classList.contains('air')) {
      online[dev] = !online[dev];
      if (online[dev]) { say(dev, dev + ' is back online and syncs.'); syncAll(); }
      else say(dev, dev + ' is in airplane mode. New edits stay on the phone.');
      render();
    }
  });

  $('#btnConflict').addEventListener('click', () => {
    setup();
    online.A = false; online.B = false;
    reps.A.edit('t3', 'title', 'Call Ramesh');
    reps.A.edit('t2', 'done', true);
    reps.B.edit('t3', 'title', 'Call plumber ASAP');
    reps.B.edit('t2', 'title', 'Pay electricity bill today');
    lines = [];
    say('', 'Both phones are in airplane mode. A and B renamed the same task, and also changed different fields of another one. Switch airplane mode off, or press Reconnect both.');
    render();
  });
  $('#btnReconnect').addEventListener('click', () => {
    online.A = true; online.B = true;
    syncAll(); render();
  });
  $('#btnReset').addEventListener('click', () => { setup(); render(); });

  setup(); render();
})();

/* ------------------------------------------------------------------
   How it works: step by step with scroll
------------------------------------------------------------------ */
(function steps() {
  const stage = $('#stage');
  if (!stage) return;
  const wrap = $('.stage-wrap');
  const items = $$('.step');
  const dots = $$('#stageDots button');
  const cap = $('#stageCap');
  function apply(n) {
    items.forEach((s, i) => s.classList.toggle('on', i === n));
    dots.forEach((d, i) => d.classList.toggle('on', i === n));
    for (let k = 1; k <= items.length; k++) stage.classList.toggle('s' + k, k <= n + 1);
    cap.textContent = (n + 1) + ' of ' + items.length + ' · ' + items[n].dataset.title;
  }
  function update() {
    const small = matchMedia('(max-width:860px)').matches;
    const sticky = wrap && getComputedStyle(wrap).position === 'sticky';
    const line = small && sticky
      ? Math.min(innerHeight * 0.85, Math.max(wrap.getBoundingClientRect().bottom + 48, innerHeight * 0.65))
      : innerHeight * (small ? 0.65 : 0.5);
    let n = 0;
    items.forEach((s, i) => { if (s.getBoundingClientRect().top < line) n = i; });
    apply(n);
  }
  function jumpTo(i) {
    const small = matchMedia('(max-width:860px)').matches;
    const sticky = wrap && getComputedStyle(wrap).position === 'sticky';
    const offset = small && sticky ? wrap.getBoundingClientRect().height + 16 : innerHeight * 0.25;
    const y = items[i].getBoundingClientRect().top + scrollY - offset;
    scrollTo({ top: Math.max(0, y), behavior: reduceMotion ? 'auto' : 'smooth' });
    apply(i);
  }
  dots.forEach((d) => d.addEventListener('click', () => jumpTo(+d.dataset.step)));
  items.forEach((s, i) => s.addEventListener('click', () => jumpTo(i)));
  addEventListener('scroll', update, { passive: true });
  addEventListener('resize', update);
  update();
})();

/* ------------------------------------------------------------------
   Scroll reveals
------------------------------------------------------------------ */
(function reveals() {
  const els = $$('.rv');
  if (!('IntersectionObserver' in window)) { els.forEach((e) => e.classList.add('in')); return; }
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
  }), { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
  els.forEach((e) => io.observe(e));
})();
