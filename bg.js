// bg.js — the pixel aquarium behind every page.
// A low-resolution canvas (1 aquarium pixel = 3 CSS pixels) scaled up with image-rendering:pixelated.
// Interactions: move the pointer and the animals swim away from it; click or tap on empty space to
// drop food that the nearest fish race to; click a fish to startle it; a finished cutout sends up bubbles.
// Respects prefers-reduced-motion (one still frame), pauses in background tabs, and can be
// switched off with the "Fish" toggle (remembered in localStorage).
(function () {
  const PX = 3;
  const KEY = 'unbg.fish';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let enabled = localStorage.getItem(KEY) !== 'off';

  // ---------- sprites ----------
  // Characters: x outline, b body, l belly, w eye white, k pupil, f fin, j jelly, t tentacle,
  // S/s shell, g skin, e eye. '.' is transparent.
  const FISH = [
    ['.....xxxx..',
     '....xbbbbx.',
     'x..xbbbwkbx',
     'xxxbbbbbbbx',
     'x..xbllllx.',
     '....xllllx.',
     '.....xxxx..'],
    ['.....xxxx..',
     '....xbbbbx.',
     '...xbbbwkbx',
     'xxxbbbbbbbx',
     '...xbllllx.',
     '....xllllx.',
     '.....xxxx..'],
  ];
  const JELLY = [
    ['..xxxxx..',
     '.xjjjjjx.',
     'xjjwjjjjx',
     'xjjjjjjjx',
     '.xxxxxxx.',
     '.t.t.t.t.',
     '..t.t.t..',
     '.t.t.t.t.',
     '..t...t..',
     '.t.t.t.t.'],
    ['..xxxxx..',
     '.xjjjjjx.',
     'xjjwjjjjx',
     'xjjjjjjjx',
     '.xxxxxxx.',
     '..t.t.t..',
     '.t.t.t.t.',
     '..t.t.t..',
     '.t.t.t.t.',
     '..t...t..'],
  ];
  const TURTLE = [
    ['........xxxxxxx........',
     '......xxSSsSSsSxx......',
     '....xxSsSSsSSsSSsxx....',
     '...xSSsSSsSSsSSsSSx.xxx',
     '..xsSSsSSsSSsSSsSSxgggx',
     '..xxxxxxxxxxxxxxxxxggex',
     '...xggx.......xggxxggx.',
     '..xggx.........xggx.xx.',
     '..xxx...........xxx....'],
    ['........xxxxxxx........',
     '......xxSSsSSsSxx......',
     '....xxSsSSsSSsSSsxx....',
     '...xSSsSSsSSsSSsSSx.xxx',
     '..xsSSsSSsSSsSSsSSxgggx',
     '..xxxxxxxxxxxxxxxxxggex',
     '....xggx.....xggxxggx..',
     '...xggx.......xggx.xx..',
     '...xxx.........xxx.....'],
  ];
  const FISH_PALETTES = [
    { b: '#ff8c42', l: '#ffd6a5' }, { b: '#4cc9f0', l: '#caf0f8' }, { b: '#f472b6', l: '#fbcfe8' },
    { b: '#a3e635', l: '#ecfccb' }, { b: '#a78bfa', l: '#ddd6fe' }, { b: '#facc15', l: '#fef9c3' },
  ];
  const BASE = { x: '#070a12', w: '#ffffff', k: '#070a12', j: '#c084fc', t: '#e9d5ff',
                 S: '#16a34a', s: '#4ade80', g: '#86efac', e: '#070a12' };

  const cache = new Map();
  function bake(rows, pal, flip) {
    const key = rows.join('|') + JSON.stringify(pal) + flip;
    if (cache.has(key)) return cache.get(key);
    const h = rows.length, w = Math.max(...rows.map(r => r.length));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d');
    rows.forEach((row, y) => [...row].forEach((ch, i) => {
      if (ch === '.') return;
      const col = pal[ch] || BASE[ch]; if (!col) return;
      g.fillStyle = col;
      g.fillRect(flip ? w - 1 - i : i, y, 1, 1);
    }));
    cache.set(key, c);
    return c;
  }
  // Shared with the demo strip on the home page.
  window.UNBG_PIXELS = { bake, FISH, JELLY, TURTLE, FISH_PALETTES };

  const canvas = document.getElementById('aquarium');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  let W = 0, H = 0;
  function resize() {
    W = Math.ceil(innerWidth / PX); H = Math.ceil(innerHeight / PX);
    canvas.width = W; canvas.height = H;
    ctx.imageSmoothingEnabled = false;
  }
  addEventListener('resize', resize);
  resize();

  // ---------- world ----------
  const rnd = (a, b) => a + Math.random() * (b - a);
  const animals = [], bubbles = [], pellets = [];
  const pointer = { x: -999, y: -999, on: false, big: false };

  function spawnFish(fromEdge) {
    const pal = FISH_PALETTES[Math.floor(Math.random() * FISH_PALETTES.length)];
    const scale = Math.random() < 0.4 ? 1 : 2;
    const dir = Math.random() < 0.5 ? 1 : -1;
    const w = FISH[0][0].length * scale, h = FISH[0].length * scale;
    animals.push({
      kind: 'fish', pal, scale, w, h, dir,
      x: fromEdge ? (dir > 0 ? -w - rnd(0, 60) : W + rnd(0, 60)) : rnd(0, W),
      y: rnd(8, H - h - 8), vx: 0, vy: 0, speed: rnd(0.18, 0.38) * (scale === 1 ? 0.8 : 1),
      phase: rnd(0, 7), dart: 0, alpha: scale === 1 ? 0.55 : 0.9, target: null, frame: rnd(0, 20),
    });
  }
  function spawnJelly() {
    const scale = Math.random() < 0.5 ? 1 : 2;
    animals.push({ kind: 'jelly', scale, w: JELLY[0][0].length * scale, h: JELLY[0].length * scale, x: rnd(0, W), y: rnd(0, H),
      vx: 0, vy: 0, phase: rnd(0, 7), alpha: scale === 1 ? 0.5 : 0.75, frame: rnd(0, 40), dir: 1 });
  }
  function spawnTurtle() {
    const dir = Math.random() < 0.5 ? 1 : -1;
    animals.push({ kind: 'turtle', scale: 2, w: Math.max(...TURTLE[0].map(r => r.length)) * 2, h: TURTLE[0].length * 2, dir, x: dir > 0 ? -60 : W + 60,
      y: rnd(H * 0.4, H - 40), vx: 0, vy: 0, speed: 0.12, phase: rnd(0, 7), dart: 0, alpha: 0.85, frame: 0 });
  }
  function populate() {
    animals.length = 0;
    const n = W < 220 ? 7 : 12;
    for (let i = 0; i < n; i++) spawnFish(false);
    for (let i = 0; i < (W < 220 ? 2 : 3); i++) spawnJelly();
    spawnTurtle();
  }
  populate();

  function bubble(x, y, n, spread) {
    for (let i = 0; i < n; i++) bubbles.push({ x: x + rnd(-spread, spread), y: y + rnd(-2, 2), vy: -rnd(0.15, 0.4), life: rnd(50, 110), s: Math.random() < 0.3 ? 2 : 1 });
  }

  // ---------- behaviour ----------
  function stepFish(e, dt, t) {
    let ax = 0, ay = 0;
    const cx = e.x + e.w / 2, cy = e.y + e.h / 2;
    if (pointer.on) {
      const R = pointer.big ? 110 : 55;
      const dx = cx - pointer.x, dy = cy - pointer.y, d = Math.hypot(dx, dy) || 1;
      if (d < R) { const f = (R - d) / R; ax += dx / d * f * 0.12; ay += dy / d * f * 0.12; e.dart = Math.max(e.dart, 30); e.target = null; }
    }
    if (e.target) {
      const p = e.target;
      if (p.eaten) e.target = null;
      else {
        const dx = p.x - cx, dy = p.y - cy, d = Math.hypot(dx, dy) || 1;
        if (d < 7) { p.eaten = true; e.target = null; bubble(cx, cy, 4, 3); e.dart = 20; }
        else { ax += dx / d * 0.05; ay += dy / d * 0.05; e.dart = Math.max(e.dart, 2); }
      }
    }
    const cruise = e.speed * (e.dart > 0 ? 2.4 : 1);
    e.vx += ax * dt; e.vy += ay * dt;
    if (Math.abs(e.vx) > 0.15 && Math.sign(e.vx) !== e.dir) e.dir = -e.dir;
    e.vx += (e.dir * cruise - e.vx) * 0.04 * dt;
    e.vy += (Math.sin(t / 700 + e.phase) * 0.12 - e.vy) * 0.05 * dt;
    e.x += e.vx * dt; e.y += e.vy * dt;
    if (e.dart > 0) e.dart -= dt;
    if (e.y < 4) { e.y = 4; e.vy = Math.abs(e.vy); }
    if (e.y > H - e.h - 4) { e.y = H - e.h - 4; e.vy = -Math.abs(e.vy); }
    if (e.x > W + 70 || e.x < -70 - e.w) { e.x = e.dir > 0 ? -e.w - rnd(0, 80) : W + rnd(0, 80); e.y = rnd(8, H - e.h - 8); }
    e.frame += dt * (e.dart > 0 ? 0.4 : 0.15);
  }
  function stepJelly(e, dt, t) {
    const pulse = Math.max(0, Math.sin(t / 900 + e.phase));
    e.vy += (-(0.05 + 0.12 * pulse) - e.vy) * 0.05 * dt;
    e.vx += (Math.sin(t / 2600 + e.phase) * 0.06 - e.vx) * 0.03 * dt;
    if (pointer.on) {
      const cx = e.x + e.w / 2, cy = e.y + e.h / 2, dx = cx - pointer.x, dy = cy - pointer.y, d = Math.hypot(dx, dy) || 1;
      if (d < 45) { const f = (45 - d) / 45; e.vx += dx / d * f * 0.05 * dt; e.vy += dy / d * f * 0.05 * dt; }
    }
    e.x += e.vx * dt; e.y += e.vy * dt;
    if (e.y < -e.h - 10) { e.y = H + 10; e.x = rnd(0, W); }
    if (e.x < -e.w) e.x = W; if (e.x > W) e.x = -e.w;
    e.frame += dt * 0.06;
  }
  function stepTurtle(e, dt, t) {
    e.vx += (e.dir * e.speed * (e.dart > 0 ? 2 : 1) - e.vx) * 0.03 * dt;
    e.vy += (Math.sin(t / 1800 + e.phase) * 0.05 - e.vy) * 0.03 * dt;
    if (pointer.on) {
      const cx = e.x + e.w / 2, cy = e.y + e.h / 2, dx = cx - pointer.x, dy = cy - pointer.y, d = Math.hypot(dx, dy) || 1;
      if (d < 50) { e.vy += dy / d * 0.04 * dt; e.dart = 20; }
    }
    if (e.dart > 0) e.dart -= dt;
    e.x += e.vx * dt; e.y += e.vy * dt;
    if (e.y < 10) e.y = 10; if (e.y > H - e.h - 6) e.y = H - e.h - 6;
    if (e.x > W + 80 || e.x < -80 - e.w) { e.dir = Math.random() < 0.5 ? 1 : -1; e.x = e.dir > 0 ? -e.w - rnd(200, 900) : W + rnd(200, 900); e.y = rnd(H * 0.4, H - 30); }
    e.frame += dt * 0.08;
  }

  function sprite(e) {
    const flip = e.dir < 0;
    if (e.kind === 'fish') return bake(FISH[Math.floor(e.frame) % 2], e.pal, flip);
    if (e.kind === 'jelly') return bake(JELLY[Math.floor(e.frame) % 2], {}, false);
    return bake(TURTLE[Math.floor(e.frame) % 2], {}, flip);
  }

  // ---------- loop ----------
  let last = 0, raf = 0, running = false;
  function update(dt, now) {
    for (const e of animals) {
      if (e.kind === 'fish') stepFish(e, dt, now); else if (e.kind === 'jelly') stepJelly(e, dt, now); else stepTurtle(e, dt, now);
    }
    for (const p of pellets) { p.y += 0.12 * dt; p.life -= dt; if (p.y > H - 3) p.life = 0; }
    for (const b of bubbles) { b.y += b.vy * dt; b.x += Math.sin(b.y / 6) * 0.1 * dt; b.life -= dt; }
    for (let i = pellets.length - 1; i >= 0; i--) if (pellets[i].eaten || pellets[i].life <= 0) pellets.splice(i, 1);
    for (let i = bubbles.length - 1; i >= 0; i--) if (bubbles[i].life <= 0 || bubbles[i].y < -2) bubbles.splice(i, 1);
  }
  function draw() {
    ctx.clearRect(0, 0, W, H);
    const order = animals.slice().sort((a, b) => a.scale - b.scale); // far (small) first
    for (const e of order) { ctx.globalAlpha = e.alpha; ctx.drawImage(sprite(e), Math.round(e.x), Math.round(e.y), e.w, e.h); }
    ctx.globalAlpha = 1; ctx.fillStyle = '#fb923c';
    for (const p of pellets) ctx.fillRect(Math.round(p.x) - 1, Math.round(p.y) - 1, 2, 2);
    ctx.fillStyle = '#bfdbfe';
    for (const b of bubbles) { ctx.globalAlpha = Math.min(0.8, b.life / 60); ctx.fillRect(Math.round(b.x), Math.round(b.y), b.s, b.s); }
    ctx.globalAlpha = 1;
  }
  function frame(now) {
    raf = 0;
    const dt = Math.min(3, (now - (last || now)) / 16.67); last = now;
    update(dt, now); draw();
    if (running && !reduce) raf = requestAnimationFrame(frame);
  }
  function start() { if (running) return; running = true; last = 0; if (!raf) raf = requestAnimationFrame(frame); }
  function stop() { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; }

  // ---------- input ----------
  function toLocal(ev) { return { x: ev.clientX / PX, y: ev.clientY / PX }; }
  addEventListener('pointermove', (ev) => { const p = toLocal(ev); pointer.x = p.x; pointer.y = p.y; pointer.on = true; pointer.big = false; }, { passive: true });
  addEventListener('dragover', (ev) => { const p = toLocal(ev); pointer.x = p.x; pointer.y = p.y; pointer.on = true; pointer.big = true; }, { passive: true });
  document.addEventListener('pointerleave', () => { pointer.on = false; });
  addEventListener('blur', () => { pointer.on = false; });
  addEventListener('click', (ev) => {
    if (!enabled || ev.target.closest('a,button,input,label,summary,details,select,textarea,.drop,.card,.demo,[role="button"]')) return;
    const p = toLocal(ev);
    // a fish under the pointer gets startled instead of fed
    const hit = animals.find(e => e.kind !== 'jelly' && p.x >= e.x - 2 && p.x <= e.x + e.w + 2 && p.y >= e.y - 2 && p.y <= e.y + e.h + 2);
    if (hit) { hit.dir = -hit.dir; hit.vx = hit.dir * 1.2; hit.dart = 50; bubble(p.x, p.y, 6, 4); return; }
    const pellet = { x: p.x, y: p.y, life: 700, eaten: false };
    pellets.push(pellet);
    animals.filter(e => e.kind === 'fish' && !e.target).map(e => ({ e, d: Math.hypot(e.x + e.w / 2 - p.x, e.y + e.h / 2 - p.y) }))
      .sort((a, b) => a.d - b.d).slice(0, 3).forEach(({ e, d }) => { if (d < 220) e.target = pellet; });
    bubble(p.x, p.y, 2, 1);
  });
  // A finished cutout: bubbles rise from the bottom and everyone gets a little burst of speed.
  document.addEventListener('unbg:done', () => { bubble(W / 2 + rnd(-W / 4, W / 4), H - 2, 14, W / 5); for (const e of animals) if (e.kind !== 'jelly') e.dart = 40; });

  document.addEventListener('visibilitychange', () => { if (!enabled) return; document.hidden ? stop() : start(); });

  // ---------- on/off toggle ----------
  function apply() {
    canvas.hidden = !enabled;
    if (enabled) { start(); if (reduce) requestAnimationFrame(frame); } else stop();
    for (const b of document.querySelectorAll('.fish-toggle')) { b.textContent = enabled ? 'Fish: on' : 'Fish: off'; b.setAttribute('aria-pressed', String(enabled)); }
  }
  for (const b of document.querySelectorAll('.fish-toggle')) b.addEventListener('click', () => { enabled = !enabled; localStorage.setItem(KEY, enabled ? 'on' : 'off'); apply(); });
  apply();
  window.UNBG_FISH = { toggle() { enabled = !enabled; localStorage.setItem(KEY, enabled ? 'on' : 'off'); apply(); }, get enabled() { return enabled; }, get pellets() { return pellets.length; }, get animals() { return animals.length; }, list: animals, pelletList: pellets, tick(n) { const t0 = performance.now(); for (let i = 0; i < n; i++) update(1, t0 + i * 16.67); draw(); } };
})();
