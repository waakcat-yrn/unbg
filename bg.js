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

  // ---------- a world: one canvas, its animals, its pointer ----------
  // opts: fish, jelly, turtle (counts), wrap (true: swim off one edge and back in the other;
  // false: bounce, like a tank), rect() → the canvas's position on screen for pointer maths.
  const rnd = (a, b) => a + Math.random() * (b - a);
  function createWorld(canvas, opts) {
    const ctx = canvas.getContext('2d');
    const animals = [], bubbles = [], pellets = [];
    const pointer = { x: -999, y: -999, on: false, big: false };
    let W = 0, H = 0, scare = 0, weeds = [], gravel = null, ambient = 0;

    function resize() {
      const r = opts.rect();
      W = Math.max(1, Math.ceil(r.width / PX)); H = Math.max(1, Math.ceil(r.height / PX));
      canvas.width = W; canvas.height = H;
      ctx.imageSmoothingEnabled = false;
      if (opts.tank) scenery();
    }
    // Tank furniture: a gravel bed and a few swaying seaweed stalks, baked once per size.
    function scenery() {
      gravel = document.createElement('canvas'); gravel.width = W; gravel.height = 4;
      const g = gravel.getContext('2d'), cols = ['#5c4a2e', '#6b5a3a', '#8a7449', '#a58b57', '#4b3d27'];
      for (let y = 0; y < 4; y++) for (let x = 0; x < W; x++) { if (y === 0 && Math.random() < 0.5) continue; g.fillStyle = cols[Math.floor(Math.random() * cols.length)]; g.fillRect(x, y, 1, 1); }
      weeds = [];
      const n = Math.max(3, Math.round(W / 45));
      for (let i = 0; i < n; i++) weeds.push({ x: rnd(4, W - 4), h: rnd(10, Math.min(26, H * 0.45)), phase: rnd(0, 7), col: Math.random() < 0.5 ? '#1f8a4c' : '#2fa866' });
    }
    function drawScenery(t) {
      if (!gravel) return;
      for (const w of weeds) {
        ctx.fillStyle = w.col;
        for (let y = 0; y < w.h; y += 2) { const sway = Math.round(Math.sin(t / 900 + w.phase + y / 5) * (y / w.h) * 2.5); ctx.fillRect(Math.round(w.x + sway), H - 4 - y, 2, 2); }
      }
      ctx.drawImage(gravel, 0, H - 4);
    }
    function spawnFish() {
      const pal = FISH_PALETTES[Math.floor(Math.random() * FISH_PALETTES.length)];
      const scale = Math.random() < (opts.smallChance ?? 0.4) ? 1 : 2;
      const dir = Math.random() < 0.5 ? 1 : -1;
      const w = FISH[0][0].length * scale, h = FISH[0].length * scale;
      animals.push({ kind: 'fish', pal, scale, w, h, dir, x: rnd(0, Math.max(1, W - w)), y: rnd(4, Math.max(5, H - h - 4)),
        vx: 0, vy: 0, speed: rnd(0.18, 0.38) * (scale === 1 ? 0.8 : 1), phase: rnd(0, 7), dart: 0,
        alpha: scale === 1 ? 0.55 : 0.9, target: null, frame: rnd(0, 20) });
    }
    function spawnJelly() {
      const scale = Math.random() < 0.5 ? 1 : 2;
      animals.push({ kind: 'jelly', scale, w: JELLY[0][0].length * scale, h: JELLY[0].length * scale, x: rnd(0, W), y: rnd(0, H),
        vx: 0, vy: 0, phase: rnd(0, 7), alpha: scale === 1 ? 0.5 : 0.75, frame: rnd(0, 40), dir: 1 });
    }
    function spawnTurtle() {
      const dir = Math.random() < 0.5 ? 1 : -1;
      animals.push({ kind: 'turtle', scale: 2, w: Math.max(...TURTLE[0].map(r => r.length)) * 2, h: TURTLE[0].length * 2, dir,
        x: dir > 0 ? -60 : W + 60, y: rnd(H * 0.4, H - 40), vx: 0, vy: 0, speed: 0.12, phase: rnd(0, 7), dart: 0, alpha: 0.85, frame: 0 });
    }
    function populate() {
      animals.length = 0;
      for (let i = 0; i < opts.fish; i++) spawnFish();
      for (let i = 0; i < opts.jelly; i++) spawnJelly();
      if (opts.turtle) spawnTurtle();
    }
    function bubble(x, y, n, spread) {
      for (let i = 0; i < n; i++) bubbles.push({ x: x + rnd(-spread, spread), y: y + rnd(-2, 2), vy: -rnd(0.15, 0.4), life: rnd(50, 110), s: Math.random() < 0.3 ? 2 : 1 });
    }
    // Keep an animal inside the box: wrap around (open water) or turn back (tank).
    function bounds(e) {
      if (e.y < 4) { e.y = 4; e.vy = Math.abs(e.vy); }
      const floor = opts.tank ? 7 : 4;
      if (e.y > H - e.h - floor) { e.y = H - e.h - floor; e.vy = -Math.abs(e.vy); }
      if (opts.wrap) {
        if (e.x > W + 70 || e.x < -70 - e.w) { e.x = e.dir > 0 ? -e.w - rnd(0, 80) : W + rnd(0, 80); e.y = rnd(8, H - e.h - 8); }
      } else {
        if (e.x < 2) { e.x = 2; e.dir = 1; e.vx = Math.abs(e.vx); }
        if (e.x > W - e.w - 2) { e.x = W - e.w - 2; e.dir = -1; e.vx = -Math.abs(e.vx); }
      }
    }
    function stepFish(e, dt, t) {
      let ax = 0, ay = 0;
      const cx = e.x + e.w / 2, cy = e.y + e.h / 2;
      if (pointer.on) {
        const R = pointer.big ? 110 : 55;
        const dx = cx - pointer.x, dy = cy - pointer.y, d = Math.hypot(dx, dy) || 1;
        if (d < R) { const f = (R - d) / R; ax += dx / d * f * 0.12; ay += dy / d * f * 0.12; e.dart = Math.max(e.dart, 30); e.target = null; }
      }
      if (scare > 0) { // something is being dropped in: flee from the middle
        const dx = cx - W / 2, dy = cy - H / 2, d = Math.hypot(dx, dy) || 1;
        ax += dx / d * 0.1; ay += dy / d * 0.04; e.dart = Math.max(e.dart, 20); e.target = null;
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
      bounds(e);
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
    function update(dt, now) {
      for (const e of animals) {
        if (e.kind === 'fish') stepFish(e, dt, now); else if (e.kind === 'jelly') stepJelly(e, dt, now); else stepTurtle(e, dt, now);
      }
      if (scare > 0) scare -= dt;
      if (opts.tank) { ambient += dt; if (ambient > 28) { ambient = 0; bubbles.push({ x: rnd(3, W - 3), y: H - 5, vy: -rnd(0.2, 0.45), life: rnd(60, 130), s: Math.random() < 0.25 ? 2 : 1 }); } }
      for (const p of pellets) { p.y += 0.12 * dt; p.life -= dt; if (p.y > H - 3) p.life = 0; }
      for (const b of bubbles) { b.y += b.vy * dt; b.x += Math.sin(b.y / 6) * 0.1 * dt; b.life -= dt; }
      for (let i = pellets.length - 1; i >= 0; i--) if (pellets[i].eaten || pellets[i].life <= 0) pellets.splice(i, 1);
      for (let i = bubbles.length - 1; i >= 0; i--) if (bubbles[i].life <= 0 || bubbles[i].y < -2) bubbles.splice(i, 1);
    }
    function draw() {
      ctx.clearRect(0, 0, W, H);
      if (opts.tank) drawScenery(performance.now());
      const order = animals.slice().sort((a, b) => a.scale - b.scale); // far (small) first
      for (const e of order) { ctx.globalAlpha = e.alpha * (opts.alpha ?? 1); ctx.drawImage(sprite(e), Math.round(e.x), Math.round(e.y), e.w, e.h); }
      ctx.globalAlpha = 1; ctx.fillStyle = '#fb923c';
      for (const p of pellets) ctx.fillRect(Math.round(p.x) - 1, Math.round(p.y) - 1, 2, 2);
      ctx.fillStyle = '#bfdbfe';
      for (const b of bubbles) { ctx.globalAlpha = Math.min(0.8, b.life / 60); ctx.fillRect(Math.round(b.x), Math.round(b.y), b.s, b.s); }
      ctx.globalAlpha = 1;
    }
    // pointer in this world's pixels, or null when outside its box
    function local(clientX, clientY) {
      const r = opts.rect();
      const x = (clientX - r.left) / PX, y = (clientY - r.top) / PX;
      return { x, y, inside: x >= 0 && y >= 0 && x <= W && y <= H };
    }
    function setPointer(clientX, clientY, big) {
      const p = local(clientX, clientY);
      pointer.x = p.x; pointer.y = p.y; pointer.on = p.inside; pointer.big = big;
    }
    function click(clientX, clientY) {
      const p = local(clientX, clientY);
      if (!p.inside) return false;
      const hit = animals.find(e => e.kind !== 'jelly' && p.x >= e.x - 2 && p.x <= e.x + e.w + 2 && p.y >= e.y - 2 && p.y <= e.y + e.h + 2);
      if (hit) { hit.dir = -hit.dir; hit.vx = hit.dir * 1.2; hit.dart = 50; bubble(p.x, p.y, 6, 4); return true; }
      const pellet = { x: p.x, y: p.y, life: 700, eaten: false };
      pellets.push(pellet);
      animals.filter(e => e.kind === 'fish' && !e.target).map(e => ({ e, d: Math.hypot(e.x + e.w / 2 - p.x, e.y + e.h / 2 - p.y) }))
        .sort((a, b) => a.d - b.d).slice(0, 3).forEach(({ e, d }) => { if (d < 220) e.target = pellet; });
      bubble(p.x, p.y, 2, 1);
      return true;
    }
    function celebrate() { bubble(W / 2 + rnd(-W / 4, W / 4), H - 2, 14, W / 5); for (const e of animals) if (e.kind !== 'jelly') e.dart = 40; }
    function splash() { bubble(W / 2, H / 2, 16, W / 4); scare = 25; }
    resize(); populate();
    return { canvas, resize, populate, update, draw, setPointer, click, celebrate, splash,
      scare() { scare = 12; }, clearPointer() { pointer.on = false; },
      get animals() { return animals.length; }, get pellets() { return pellets.length; }, list: animals, pelletList: pellets };
  }

  // ---------- the worlds on this page ----------
  const worlds = [];
  const main = document.getElementById('aquarium');
  if (main) worlds.push(createWorld(main, { fish: innerWidth < 660 ? 7 : 12, jelly: innerWidth < 660 ? 2 : 3, turtle: true, wrap: true,
    rect: () => ({ left: 0, top: 0, width: innerWidth, height: innerHeight }) }));
  const tankCanvas = document.getElementById('tank');
  const tank = tankCanvas && createWorld(tankCanvas, { fish: 6, jelly: 1, turtle: false, wrap: false, smallChance: 0.2, alpha: 0.95, tank: true,
    rect: () => tankCanvas.parentElement.getBoundingClientRect() });
  if (tank) {
    worlds.push(tank);
    const zone = tankCanvas.parentElement;
    new ResizeObserver(() => { tank.resize(); tank.populate(); }).observe(zone);
    for (const ev of ['dragenter', 'dragover']) zone.addEventListener(ev, () => tank.scare());
    zone.addEventListener('drop', () => tank.splash());
    document.addEventListener('unbg:dropped', () => tank.splash());
  }
  if (!worlds.length) return;
  addEventListener('resize', () => { for (const w of worlds) w.resize(); if (worlds[0] === tank) return; worlds[0].populate(); });

  // ---------- loop ----------
  let last = 0, raf = 0, running = false;
  function frame(now) {
    raf = 0;
    const dt = Math.min(3, (now - (last || now)) / 16.67); last = now;
    for (const w of worlds) { w.update(dt, now); w.draw(); }
    if (running && !reduce) raf = requestAnimationFrame(frame);
  }
  function start() { if (running) return; running = true; last = 0; if (!raf) raf = requestAnimationFrame(frame); }
  function stop() { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; }

  // ---------- input ----------
  addEventListener('pointermove', (ev) => { for (const w of worlds) w.setPointer(ev.clientX, ev.clientY, false); }, { passive: true });
  addEventListener('dragover', (ev) => { for (const w of worlds) w.setPointer(ev.clientX, ev.clientY, true); }, { passive: true });
  document.addEventListener('pointerleave', () => { for (const w of worlds) w.clearPointer(); });
  addEventListener('blur', () => { for (const w of worlds) w.clearPointer(); });
  addEventListener('click', (ev) => {
    if (!enabled || ev.target.closest('a,button,input,label,summary,details,select,textarea,.drop,.card,.demo,[role="button"]')) return;
    worlds[0].click(ev.clientX, ev.clientY);
  });
  // A finished cutout: bubbles rise and everyone gets a little burst of speed.
  document.addEventListener('unbg:done', () => { for (const w of worlds) w.celebrate(); });
  document.addEventListener('visibilitychange', () => { if (!enabled) return; document.hidden ? stop() : start(); });

  // ---------- on/off toggle ----------
  function apply() {
    for (const w of worlds) w.canvas.hidden = !enabled;
    if (enabled) { start(); if (reduce) requestAnimationFrame(frame); } else stop();
    for (const b of document.querySelectorAll('.fish-toggle')) { b.textContent = enabled ? 'Fish: on' : 'Fish: off'; b.setAttribute('aria-pressed', String(enabled)); }
  }
  for (const b of document.querySelectorAll('.fish-toggle')) b.addEventListener('click', () => { enabled = !enabled; localStorage.setItem(KEY, enabled ? 'on' : 'off'); apply(); });
  apply();
  const w0 = worlds[0];
  window.UNBG_FISH = { toggle() { enabled = !enabled; localStorage.setItem(KEY, enabled ? 'on' : 'off'); apply(); }, get enabled() { return enabled; },
    get pellets() { return w0.pellets; }, get animals() { return w0.animals; }, list: w0.list, pelletList: w0.pelletList, tank,
    tick(n) { const t0 = performance.now(); for (let i = 0; i < n; i++) for (const w of worlds) w.update(1, t0 + i * 16.67); for (const w of worlds) w.draw(); } };
})();
