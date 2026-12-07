// editor.js — touch-up editor for a finished cutout.
// The result is kept as two full-resolution canvases on the card: `orig` (the photo) and `mask`
// (alpha = what to keep). Erase paints alpha away, Restore paints it back; the visible cutout is
// orig masked by mask. Only the brushed rectangle is recomposed per stroke, so big photos stay smooth.

import { embedPhoto, segment } from './magic.js';

const $ = (s, r = document) => r.querySelector(s);

export function compose(orig, mask, target) {
  const c = target || document.createElement('canvas');
  c.width = orig.width; c.height = orig.height;
  const ctx = c.getContext('2d');
  ctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(orig, 0, 0);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  return c;
}

function cloneCanvas(src) {
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}

const TEMPLATE = `
  <div class="ed-top">
    <div class="ed-group ed-tools" role="group" aria-label="Tool">
      <button type="button" data-tool="erase" class="active" title="Erase (E)">Erase</button>
      <button type="button" data-tool="restore" title="Restore (R)">Restore</button>
      <button type="button" data-tool="magic" title="Magic select (A): scribble over an object to select it exactly">Magic</button>
      <button type="button" data-tool="move" title="Move (M)">Move</button>
    </div>
    <span class="ed-group ed-magic" role="group" aria-label="Magic mode" hidden>
      <button type="button" data-mode="add" class="active" title="Add the selected object to the cutout">Add</button>
      <button type="button" data-mode="remove" title="Remove the selected object from the cutout">Remove</button>
    </span>
    <label class="ed-group">Size <input type="range" class="ed-size" min="3" max="400" step="1"></label>
    <label class="ed-group">Soft <input type="range" class="ed-soft" min="0" max="100" value="55"></label>
    <label class="ed-group">Zoom <input type="range" class="ed-zoom" min="1" max="8" step="0.05" value="1"></label>
    <label class="ed-group ed-check"><input type="checkbox" class="ed-ghost" checked> Show original</label>
    <button type="button" class="btn ghost ed-undo" disabled title="Undo (⌘Z)">Undo</button>
    <span class="ed-end">
      <button type="button" class="btn ghost ed-cancel">Cancel</button>
      <button type="button" class="btn white ed-apply">Apply</button>
    </span>
  </div>
  <div class="ed-view">
    <div class="ed-stage">
      <div class="checker"></div>
      <canvas class="ed-ghostc"></canvas>
      <canvas class="ed-canvas"></canvas>
      <svg class="ed-scribble" aria-hidden="true"><polyline points=""></polyline></svg>
      <div class="ed-cursor" hidden></div>
    </div>
  </div>
  <div class="ed-hint"><b>Erase</b> paints leftover background away. <b>Restore</b> brings back what the model removed. <b>Magic</b> finds a whole object from a rough scribble. Scroll to pan, pinch or use Zoom to get close.</div>`;
const HINTS = {
  erase: '<b>Erase</b> paints leftover background away. Lower <b>Soft</b> for a hard edge, raise it for a feathered one.',
  restore: '<b>Restore</b> paints back parts of the photo the model cut away, using the faint original underneath as a guide.',
  magic: '<b>Magic</b>: scribble over most of an object (or just click it) and its exact outline is <b>added</b> to the cutout, or <b>removed</b> from it. Best on whole objects; use the brushes for hair and glass.',
  move: 'Drag to pan. Ctrl or ⌘ + scroll wheel zooms around the pointer.',
};

export function openEditor(card, onApply) {
  const orig = card._orig, base = card._mask;
  if (!orig || !base) return;
  const W = orig.width, H = orig.height;
  const mask = cloneCanvas(base);          // working copy; discarded on cancel
  const mctx = mask.getContext('2d');
  const cut = compose(orig, mask);         // what the user sees
  const cctx = cut.getContext('2d');
  const before = document.createElement('canvas'); before.width = W; before.height = H; // mask at stroke start
  const bctx = before.getContext('2d');

  const root = document.createElement('div');
  root.className = 'editor';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', 'Touch up');
  root.innerHTML = TEMPLATE;
  document.body.appendChild(root);
  document.body.classList.add('editing');

  const view = $('.ed-view', root), stage = $('.ed-stage', root), cursor = $('.ed-cursor', root);
  const ghost = $('.ed-ghostc', root), disp = $('.ed-canvas', root);
  const scribble = $('.ed-scribble', root), scribbleLine = $('polyline', scribble), hint = $('.ed-hint', root);
  scribble.setAttribute('viewBox', `0 0 ${W} ${H}`);
  ghost.width = disp.width = W; ghost.height = disp.height = H;
  ghost.getContext('2d').drawImage(orig, 0, 0);
  const dctx = disp.getContext('2d');
  dctx.drawImage(cut, 0, 0);

  // ----- state -----
  let tool = 'erase', zoom = 1, fit = 1;
  let size = Math.max(8, Math.round(Math.min(W, H) / 22));
  let soft = 0.55;
  const sizeEl = $('.ed-size', root), softEl = $('.ed-soft', root), zoomEl = $('.ed-zoom', root);
  sizeEl.max = Math.max(50, Math.round(Math.min(W, H) / 3)); sizeEl.value = size;
  const undo = [], undoBtn = $('.ed-undo', root);

  function layout() {
    const vw = view.clientWidth - 32, vh = view.clientHeight - 32;
    fit = Math.min(vw / W, vh / H, 1);
    const w = Math.round(W * fit * zoom), h = Math.round(H * fit * zoom);
    stage.style.width = w + 'px'; stage.style.height = h + 'px';
    stage.style.margin = (w < vw ? (vh - h) / 2 + 16 : 16) + 'px ' + (w < vw ? (vw - w) / 2 + 16 : 16) + 'px';
  }
  function setZoom(z, cx, cy) {
    // keep the point under (cx, cy) in the view fixed while zooming
    const rect = stage.getBoundingClientRect();
    const px = (cx - rect.left) / rect.width, py = (cy - rect.top) / rect.height;
    const sx = view.scrollLeft, sy = view.scrollTop, left = rect.left - view.getBoundingClientRect().left + sx, top = rect.top - view.getBoundingClientRect().top + sy;
    zoom = Math.max(1, Math.min(8, z)); zoomEl.value = zoom;
    layout();
    const nrect = stage.getBoundingClientRect();
    const nleft = nrect.left - view.getBoundingClientRect().left + view.scrollLeft, ntop = nrect.top - view.getBoundingClientRect().top + view.scrollTop;
    view.scrollLeft = nleft + px * nrect.width - (cx - view.getBoundingClientRect().left);
    view.scrollTop = ntop + py * nrect.height - (cy - view.getBoundingClientRect().top);
    void left; void top;
  }
  layout();
  addEventListener('resize', layout);

  // ----- brush -----
  function stamp(x, y) {
    const r = size / 2;
    const g = mctx.createRadialGradient(x, y, r * (1 - soft), x, y, r);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    mctx.globalCompositeOperation = tool === 'erase' ? 'destination-out' : 'source-over';
    mctx.fillStyle = g;
    mctx.beginPath(); mctx.arc(x, y, r, 0, Math.PI * 2); mctx.fill();
  }
  function recompose(x0, y0, x1, y1) {
    const pad = size / 2 + 2;
    const rx = Math.max(0, Math.floor(Math.min(x0, x1) - pad)), ry = Math.max(0, Math.floor(Math.min(y0, y1) - pad));
    const rw = Math.min(W, Math.ceil(Math.max(x0, x1) + pad)) - rx, rh = Math.min(H, Math.ceil(Math.max(y0, y1) + pad)) - ry;
    if (rw <= 0 || rh <= 0) return;
    cctx.save(); cctx.beginPath(); cctx.rect(rx, ry, rw, rh); cctx.clip();
    cctx.clearRect(rx, ry, rw, rh);
    cctx.globalCompositeOperation = 'source-over'; cctx.drawImage(orig, rx, ry, rw, rh, rx, ry, rw, rh);
    cctx.globalCompositeOperation = 'destination-in'; cctx.drawImage(mask, rx, ry, rw, rh, rx, ry, rw, rh);
    cctx.restore();
    dctx.clearRect(rx, ry, rw, rh); dctx.drawImage(cut, rx, ry, rw, rh, rx, ry, rw, rh);
    // grow the stroke's bounding box for undo
    box.x0 = Math.min(box.x0, rx); box.y0 = Math.min(box.y0, ry); box.x1 = Math.max(box.x1, rx + rw); box.y1 = Math.max(box.y1, ry + rh);
  }
  let box = null, last = null, painting = false, moving = null;
  function toImage(ev) {
    const r = disp.getBoundingClientRect();
    return { x: (ev.clientX - r.left) * (W / r.width), y: (ev.clientY - r.top) * (H / r.height) };
  }
  function strokeTo(p) {
    if (!last) { stamp(p.x, p.y); recompose(p.x, p.y, p.x, p.y); last = p; return; }
    const d = Math.hypot(p.x - last.x, p.y - last.y), step = Math.max(1, size * 0.18);
    const n = Math.ceil(d / step);
    for (let i = 1; i <= n; i++) stamp(last.x + (p.x - last.x) * i / n, last.y + (p.y - last.y) * i / n);
    recompose(last.x, last.y, p.x, p.y);
    last = p;
  }

  // ----- magic select -----
  let magicMode = 'add', magicBusy = false, scribblePts = null;
  const magicSession = () => card._magic || (card._magic = embedPhoto(orig, (t) => { hint.innerHTML = t; }).catch(e => { card._magic = null; throw e; }));
  function setHint(t) { hint.innerHTML = t; }
  // Up to ten points spread evenly along the scribble; a tap gives one.
  function samplePoints(pts, n = 10) {
    if (pts.length < 3) return [pts[0]];
    const seg = [0]; for (let i = 1; i < pts.length; i++) seg.push(seg[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    const L = seg[seg.length - 1]; if (L < 4) return [pts[0]];
    const out = []; let j = 0;
    for (let k = 0; k < n; k++) {
      const d = L * (k + 0.5) / n; while (j < seg.length - 2 && seg[j + 1] < d) j++;
      const t = (d - seg[j]) / Math.max(1e-6, seg[j + 1] - seg[j]);
      out.push({ x: pts[j].x + (pts[j + 1].x - pts[j].x) * t, y: pts[j].y + (pts[j + 1].y - pts[j].y) * t });
    }
    return out;
  }
  async function magicApply(pts) {
    if (magicBusy) return; magicBusy = true; root.classList.add('ed-busy');
    try {
      const session = await magicSession();
      setHint('Finding the outline…');
      const { mask: m, box: mb, score } = await segment(session, samplePoints(pts));
      if (!mb) { setHint('Nothing found there. Try a longer scribble across the object.'); return; }
      bctx.globalCompositeOperation = 'copy'; bctx.drawImage(mask, 0, 0);    // snapshot for undo
      const bw = mb.x1 - mb.x0, bh = mb.y1 - mb.y0;
      const mc = document.createElement('canvas'); mc.width = bw; mc.height = bh;
      const im = new ImageData(bw, bh);
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { const v = m[(mb.y0 + y) * W + mb.x0 + x]; const j = (y * bw + x) * 4; im.data[j] = im.data[j + 1] = im.data[j + 2] = 255; im.data[j + 3] = v; }
      mc.getContext('2d').putImageData(im, 0, 0);
      mctx.save();
      mctx.globalCompositeOperation = magicMode === 'add' ? 'source-over' : 'destination-out';
      mctx.filter = `blur(${Math.max(0.6, Math.min(W, H) / 2000)}px)`;   // a hair of softness on the model's hard edge
      mctx.drawImage(mc, mb.x0, mb.y0);
      mctx.restore();
      box = { x0: W, y0: H, x1: 0, y1: 0 };
      const s = size; size = 4; recompose(mb.x0, mb.y0, mb.x1, mb.y1); size = s;
      undo.push({ x: box.x0, y: box.y0, data: bctx.getImageData(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0) });
      if (undo.length > 25) undo.shift();
      undoBtn.disabled = false;
      setHint(`${magicMode === 'add' ? 'Added' : 'Removed'} an object (confidence ${Math.min(100, Math.round(score * 100))}%). Scribble the next one, or undo.`);
    } catch (e) {
      console.error(e); setHint(`Magic select could not run here: ${e.message || e}`);
    } finally { magicBusy = false; root.classList.remove('ed-busy'); }
  }
  for (const b of root.querySelectorAll('[data-mode]')) b.addEventListener('click', () => {
    magicMode = b.dataset.mode;
    root.querySelectorAll('[data-mode]').forEach(x => x.classList.toggle('active', x === b));
  });

  disp.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 && ev.pointerType === 'mouse') return;
    try { disp.setPointerCapture(ev.pointerId); } catch {}
    if (tool === 'move') { moving = { x: ev.clientX, y: ev.clientY, sx: view.scrollLeft, sy: view.scrollTop }; return; }
    if (tool === 'magic') { if (magicBusy) return; const p = toImage(ev); scribblePts = [p]; scribbleLine.setAttribute('points', `${p.x},${p.y}`); return; }
    bctx.globalCompositeOperation = 'copy'; bctx.drawImage(mask, 0, 0); // snapshot for undo
    box = { x0: W, y0: H, x1: 0, y1: 0 }; last = null; painting = true;
    strokeTo(toImage(ev));
  });
  disp.addEventListener('pointermove', (ev) => {
    const r = disp.getBoundingClientRect();
    cursor.hidden = tool === 'move' || tool === 'magic';
    cursor.style.left = (ev.clientX - r.left) + 'px'; cursor.style.top = (ev.clientY - r.top) + 'px';
    cursor.style.width = cursor.style.height = (size * r.width / W) + 'px';
    if (moving) { view.scrollLeft = moving.sx - (ev.clientX - moving.x); view.scrollTop = moving.sy - (ev.clientY - moving.y); return; }
    if (scribblePts) { const p = toImage(ev); scribblePts.push(p); scribbleLine.setAttribute('points', scribbleLine.getAttribute('points') + ` ${p.x},${p.y}`); return; }
    if (!painting) return;
    const coalesced = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [];
    const events = coalesced.length ? coalesced : [ev];
    for (const e of events) strokeTo(toImage(e));
  });
  const end = () => {
    moving = null;
    if (scribblePts) { const pts = scribblePts; scribblePts = null; scribbleLine.setAttribute('points', ''); magicApply(pts); return; }
    if (!painting) return;
    painting = false;
    if (box.x1 > box.x0 && box.y1 > box.y0) {
      undo.push({ x: box.x0, y: box.y0, data: bctx.getImageData(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0) });
      if (undo.length > 25) undo.shift();
      undoBtn.disabled = false;
    }
  };
  disp.addEventListener('pointerup', end); disp.addEventListener('pointercancel', end);
  disp.addEventListener('pointerleave', () => { cursor.hidden = true; });
  disp.addEventListener('contextmenu', (e) => e.preventDefault());

  function doUndo() {
    const u = undo.pop(); if (!u) return;
    mctx.globalCompositeOperation = 'source-over';
    mctx.putImageData(u.data, u.x, u.y);
    box = { x0: W, y0: H, x1: 0, y1: 0 };
    const s = size; size = 0; recompose(u.x, u.y, u.x + u.data.width, u.y + u.data.height); size = s;
    undoBtn.disabled = !undo.length;
  }

  // ----- controls -----
  for (const b of root.querySelectorAll('[data-tool]')) b.addEventListener('click', () => setTool(b.dataset.tool));
  function setTool(t) {
    tool = t;
    root.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === t));
    root.dataset.tool = t;
    $('.ed-magic', root).hidden = t !== 'magic';
    setHint(HINTS[t] || HINTS.erase);
    if (t === 'magic') magicSession().then(() => { if (tool === 'magic') setHint(HINTS.magic); }).catch(e => setHint(`Magic select could not load: ${e.message || e}`));
  }
  setTool('erase');
  sizeEl.addEventListener('input', () => { size = +sizeEl.value; });
  softEl.addEventListener('input', () => { soft = softEl.value / 100; });
  zoomEl.addEventListener('input', () => { const r = view.getBoundingClientRect(); setZoom(+zoomEl.value, r.left + r.width / 2, r.top + r.height / 2); });
  $('.ed-ghost', root).addEventListener('change', (e) => { ghost.style.opacity = e.target.checked ? '' : '0'; });
  view.addEventListener('wheel', (ev) => { if (!ev.ctrlKey && !ev.metaKey) return; ev.preventDefault(); setZoom(zoom * (ev.deltaY < 0 ? 1.1 : 0.9), ev.clientX, ev.clientY); }, { passive: false });
  undoBtn.addEventListener('click', doUndo);

  function close() {
    removeEventListener('resize', layout); removeEventListener('keydown', keys);
    root.remove(); document.body.classList.remove('editing');
  }
  $('.ed-cancel', root).addEventListener('click', close);
  $('.ed-apply', root).addEventListener('click', () => { card._mask = mask; onApply(cut); close(); });
  function keys(ev) {
    if (ev.target.tagName === 'INPUT') return;
    const k = ev.key.toLowerCase();
    if (k === 'escape') close();
    else if (k === 'e') setTool('erase'); else if (k === 'r') setTool('restore'); else if (k === 'm') setTool('move'); else if (k === 'a') setTool('magic');
    else if (k === '[') { size = Math.max(3, Math.round(size / 1.2)); sizeEl.value = size; }
    else if (k === ']') { size = Math.min(+sizeEl.max, Math.round(size * 1.2)); sizeEl.value = size; }
    else if (k === 'z' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); doUndo(); }
  }
  addEventListener('keydown', keys);
  return root;
}
