import { openEditor, compose } from './editor.js';

// The model, the mirrored pass, the tiled pass and the edge refinement all live in engine.js, which
// normally runs inside a Web Worker so the page stays responsive while a photo is processed. Where a
// worker cannot reach the GPU (and the page can), the same engine runs on the page instead.

// ---------- quality: HD on computers with a capable GPU, Fast on phones or when HD has failed here before ----------
const QUALITY_KEY = 'unbg.quality', HD_FAILED_KEY = 'unbg.hd.failed';
const isMobile = navigator.userAgentData?.mobile ?? (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 900));
let hdCapable = false;
async function canHD() { await enginePromise; return hdCapable; }
async function wantHD() {
  const pref = localStorage.getItem(QUALITY_KEY);
  if (pref === 'fast') return false;
  if (pref !== 'hd' && (isMobile || localStorage.getItem(HD_FAILED_KEY))) return false;
  return canHD();
}

const $ = (s, r = document) => r.querySelector(s);
const drop = $('#drop'), fileInput = $('#file'), results = $('#results');
const status = $('#status'), statusText = $('#status-text'), barFill = $('#bar-fill');
const tpl = $('#card-tpl');

let statusToken = 0;
function setStatus(text, pct = null, error = false) {
  statusToken++;
  status.hidden = false;
  status.classList.toggle('error', error);
  status.classList.toggle('busy', pct === 'busy');   // 'busy': something is working but has no measurable progress
  statusText.textContent = text;
  if (pct !== null && pct !== 'busy') { const p = `${Math.max(0, Math.min(100, pct))}%`; barFill.style.width = p; const fish = $('#bar-fish'); if (fish) fish.style.left = p; }
}

// ---------- the engine: in a worker when it can be, on the page otherwise ----------
let engineInfo = { hd: false, label: 'Fast', device: '' };   // what is loaded right now, for the meta line and the toggle
let inWorker = false;

function onEngineEvent(ev) {
  if (ev.type === 'status') setStatus(ev.text, ev.pct, ev.error);
  else if (ev.type === 'remember') { if (ev.value == null) localStorage.removeItem(ev.key); else localStorage.setItem(ev.key, ev.value); }
  else if (ev.type === 'hdFailed') { localStorage.setItem(HD_FAILED_KEY, '1'); localStorage.removeItem(QUALITY_KEY); }
}
function rememberedBackends() {
  const r = {};
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith('unbg.backend.')) r[k] = localStorage.getItem(k); }
  return r;
}

// Both flavours answer the same calls: configure(prefs), load(), reset(), remove({rgba, W, H}), everything({rgba, W, H, alpha}, onTile),
// and for the editor magicEmbed({rgba, W, H}, onText) → handle, magicSegment(handle, points), magicDrop(handle).
function remoteEngine(worker) {
  let seq = 0; const pending = new Map();
  worker.onmessage = ({ data }) => {
    if (data.type === 'event') return onEngineEvent(data.ev);
    const p = pending.get(data.id); if (!p) return;
    if (data.type === 'progress') return p.onProgress?.(data);
    pending.delete(data.id);
    if (data.type === 'result') p.resolve(data.result); else p.reject(new Error(data.message));
  };
  worker.onerror = (e) => { for (const p of pending.values()) p.reject(e.error || new Error(e.message || 'worker failed')); pending.clear(); };
  const call = (op, args, transfer = [], onProgress) => new Promise((resolve, reject) => {
    const id = ++seq; pending.set(id, { resolve, reject, onProgress });
    worker.postMessage({ id, op, args }, transfer);
  });
  return {
    hello: () => call('hello'),
    configure: (prefs) => call('configure', { prefs }),
    load: () => call('load'),
    reset: () => call('reset'),
    remove: ({ rgba, W, H }) => call('remove', { rgba, W, H }, [rgba.buffer]),
    everything: ({ rgba, W, H, alpha }, onTile) => call('everything', { rgba, W, H, alpha }, [rgba.buffer], (d) => onTile?.(d.n, d.total)),
    magicEmbed: ({ rgba, W, H }, onText) => call('magicEmbed', { rgba, W, H }, [rgba.buffer], (d) => onText?.(d.text)),
    magicSegment: (handle, points) => call('magicSegment', { id: handle.id, points }),
    magicDrop: (handle) => call('magicDrop', { id: handle.id }),
  };
}
function localEngine(eng) {
  return {
    configure: async (prefs) => eng.configure(prefs),
    load: () => eng.load(),
    reset: () => eng.reset(),
    remove: ({ rgba, W, H }) => eng.remove(rgba, W, H),
    everything: ({ rgba, W, H, alpha }, onTile) => eng.everything(rgba, W, H, alpha, onTile),
    magicEmbed: ({ rgba, W, H }, onText) => eng.magicEmbed(rgba, W, H, onText),
    magicSegment: (handle, points) => eng.magicSegment(handle.id, points),
    magicDrop: async (handle) => eng.magicDrop(handle.id),
  };
}
async function hasWebGPU() {
  try { return !!navigator.gpu && !!(await navigator.gpu.requestAdapter()); } catch { return false; }
}
const enginePromise = (async () => {
  const gpuHere = await hasWebGPU();
  let worker;
  try {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    const remote = remoteEngine(worker);
    const hi = await Promise.race([
      remote.hello(),
      new Promise((_, rej) => { worker.addEventListener('error', (e) => rej(e.error || new Error(e.message || 'worker failed to start'))); }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('worker took too long to start')), 60000)),
    ]);
    if (gpuHere && !hi.gpu) throw new Error('WebGPU is not available in workers here');
    hdCapable = hi.hd; inWorker = true;
    return remote;
  } catch (e) {
    console.warn('Running the model on the page instead of a worker:', e);
    worker?.terminate();
    const { createEngine, gpuInfo } = await import('./engine.js');
    hdCapable = (await gpuInfo()).hd;
    return localEngine(createEngine(onEngineEvent));
  }
})();

// ---------- model loading ----------
let loadPromise = null;
function loadModel() {
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    const eng = await enginePromise;
    await eng.configure({ hd: await wantHD(), remembered: rememberedBackends() });
    try {
      engineInfo = await eng.load();
      const tok = statusToken;
      setTimeout(() => { if (statusToken === tok) status.hidden = true; }, 1800);
      updateQualityToggle();
      return engineInfo;
    } catch (e) { loadPromise = null; throw e; }
  })();
  return loadPromise;
}
// Drop the loaded model so the next photo loads afresh (after a quality change).
async function resetModel() {
  const eng = await enginePromise;
  loadPromise = null;
  await eng.reset();
}

// ---------- processing ----------
// Decode the photo to a canvas at its full size (orientation applied), as the browser sees it.
async function decodeImage(file) {
  let img;
  try { img = await createImageBitmap(file); }
  catch {
    img = await new Promise((res, rej) => {
      const i = new Image(), u = URL.createObjectURL(file);
      i.onload = () => { URL.revokeObjectURL(u); res(i); };
      i.onerror = () => { URL.revokeObjectURL(u); rej(new Error('this file is not an image the browser can open')); };
      i.src = u;
    });
  }
  const c = document.createElement('canvas');
  c.width = img.width || img.naturalWidth; c.height = img.height || img.naturalHeight;
  c.getContext('2d').drawImage(img, 0, 0);
  img.close?.();
  return c;
}
const pixelsOf = (canvas) => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
function matteCanvas(alpha, W, H) {
  const mp = new Uint8ClampedArray(alpha.length * 4);
  for (let i = 0, j = 0; i < alpha.length; i++, j += 4) { mp[j] = mp[j + 1] = mp[j + 2] = 255; mp[j + 3] = alpha[i]; }
  const matte = document.createElement('canvas');
  matte.width = W; matte.height = H;
  matte.getContext('2d').putImageData(new ImageData(mp, W, H), 0, 0);
  return matte;
}

// Magic select for the editor, through the same engine (so the slow photo read happens off the page too).
const magic = {
  embed: async (orig, onText) => (await enginePromise).magicEmbed({ rgba: pixelsOf(orig), W: orig.width, H: orig.height }, onText),
  segment: async (handle, points) => (await enginePromise).magicSegment(handle, points),
};

async function removeBackground(file, card) {
  const eng = await enginePromise;
  await loadModel();
  const t0 = performance.now();

  const orig = await decodeImage(file);
  const W = orig.width, H = orig.height;
  // The pixels go to the engine (handed over, not copied); the matte comes back at the photo's full size.
  const r = await eng.remove({ rgba: pixelsOf(orig), W, H });
  engineInfo = { hd: r.hd, label: r.label, device: r.device }; updateQualityToggle();
  const alpha = r.alpha;
  const matte = matteCanvas(alpha, W, H);
  card._alpha = alpha; card._hd = r.hd; card._device = r.device;
  // A single-subject model on a photo full of things keeps the one it finds most striking: offer the slower pass.
  $('.more', card).hidden = r.coverage >= 0.15;

  card._orig = orig;
  card._mask = matte;
  card._cut = compose(orig, matte);
  card._ms = performance.now() - t0;
  await renderCard(card);
  fillAfterRow(card);
  card.classList.add('done');
  document.dispatchEvent(new CustomEvent('unbg:done'));
}

// "Keep everything": the engine runs the model again on six overlapping tiles and keeps the union of the mattes.
async function keepEverything(card) {
  const eng = await enginePromise;
  const orig = card._orig, W = orig.width, H = orig.height;
  const label = $('.spinner span', card);
  card.classList.remove('done'); label.textContent = 'Looking for more objects…';
  $('.more', card).hidden = true;
  const t0 = performance.now();
  const r = await eng.everything({ rgba: pixelsOf(orig), W, H, alpha: card._alpha }, (n, total) => { label.textContent = `Looking for more objects… ${n}/${total}`; });
  const alpha = r.alpha;
  card._alpha = alpha; card._mask = matteCanvas(alpha, W, H); card._cut = compose(orig, card._mask);
  card._everything = true; card._ms += performance.now() - t0;
  await renderCard(card);
  label.textContent = 'Removing background…';
  card.classList.add('done');
}

async function renderCard(card) {
  const cut = card._cut;
  const bg = card._bg || 'transparent';
  let canvas = cut;
  if (bg !== 'transparent') {
    canvas = document.createElement('canvas');
    canvas.width = cut.width; canvas.height = cut.height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(cut, 0, 0);
  }
  const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
  if (card._outUrl) URL.revokeObjectURL(card._outUrl);
  card._outUrl = URL.createObjectURL(blob);
  $('.out', card).src = card._outUrl;
  const dl = $('.download', card);
  dl.href = card._outUrl;
  dl.download = card._name.replace(/\.[^.]+$/, '') + '-nobg.png';
  dl.removeAttribute('aria-disabled');
  $('.meta', card).textContent = `${cut.width}×${cut.height} · ${(blob.size / 1048576).toFixed(1)} MB · ${(card._ms / 1000).toFixed(1)}s on ${card._device || engineInfo.device}${card._hd ? ' · HD' : ''}${card._everything ? ' · everything' : ''}${card._edited ? ' · touched up' : ''}`;
  $('.edit', card).removeAttribute('aria-disabled');
}

// ---------- revenue hooks (all optional, driven by config.js via site.js) ----------
const { config: CFG, isUrl, applyDonate } = window.UNBG;

function applyAds() {
  // One AdSense unit under the results. Loaded only when both ids are present.
  const { client, slot } = CFG.adsense || {};
  const ad = $('#ad-slot');
  if (!ad || !client || !slot) return;
  const script = document.createElement('script');
  script.async = true;
  script.crossOrigin = 'anonymous';
  script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(client)}`;
  document.head.appendChild(script);
  const ins = document.createElement('ins');
  ins.className = 'adsbygoogle';
  ins.style.display = 'block';
  ins.dataset.adClient = client;
  ins.dataset.adSlot = slot;
  ins.dataset.adFormat = 'auto';
  ins.dataset.fullWidthResponsive = 'true';
  ad.appendChild(ins);
  ad.hidden = false;
  (window.adsbygoogle = window.adsbygoogle || []).push({});
}
applyAds();

// Under a finished result: the donation thank-you (if configured) plus any affiliate links.
// The row stays hidden when there is nothing to show.
function fillAfterRow(card) {
  const row = $('.after', card);
  const aff = $('.affiliates', card);
  aff.textContent = '';
  const links = (CFG.affiliates || []).filter(a => a && a.label && isUrl(a.url));
  for (const a of links) {
    const el = document.createElement('a');
    el.href = a.url; el.textContent = a.label; el.target = '_blank'; el.rel = 'noopener sponsored';
    aff.appendChild(el);
  }
  const hasDonate = applyDonate(row);
  row.hidden = !(hasDonate || links.length);
}

// ---------- UI ----------
function makeCard(file) {
  const card = tpl.content.firstElementChild.cloneNode(true);
  card._name = file.name || 'image';
  const origUrl = URL.createObjectURL(file);
  $('.orig', card).src = origUrl;
  $('.compare', card).hidden = false;
  $('.download', card).setAttribute('aria-disabled', 'true');
  $('.meta', card).textContent = card._name;

  $('.cmp', card).addEventListener('input', (e) => {
    $('.compare', card).style.clipPath = `inset(0 0 0 ${e.target.value}%)`;
  });

  for (const b of card.querySelectorAll('.bg')) {
    const pick = async (val) => {
      card.querySelectorAll('.bg').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      card._bg = val;
      if (card._cut) await renderCard(card);
    };
    const input = b.querySelector('input[type=color]');
    if (input) input.addEventListener('input', () => pick(input.value));
    else b.addEventListener('click', () => pick(b.dataset.bg));
  }

  $('.edit', card).addEventListener('click', () => {
    if (!card._cut) return;
    openEditor(card, async (cut) => { card._cut = cut; card._edited = true; await renderCard(card); }, magic);
  });

  $('.more', card).addEventListener('click', () => {
    if (!card._cut || card.classList.contains('working')) return;
    card.classList.add('working');
    keepEverything(card).catch(err => { console.error(err); $('.spinner span', card).textContent = `Failed: ${err.message || err}`; }).finally(() => card.classList.remove('working'));
  });

  $('.remove', card).addEventListener('click', () => {
    URL.revokeObjectURL(origUrl);
    if (card._outUrl) URL.revokeObjectURL(card._outUrl);
    card.remove();
  });

  results.prepend(card);
  return card;
}

let queue = Promise.resolve();
function handleFiles(files) {
  const imgs = [...files].filter(f => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name));
  if (!imgs.length) return;
  for (const file of imgs) {
    const card = makeCard(file);
    queue = queue.then(() => removeBackground(file, card)).catch(err => {
      console.error(err);
      $('.spinner span', card).textContent = `Failed: ${err.message || err}`;
      $('.spinner div', card).style.display = 'none';
    });
  }
  // Warm the model as early as possible.
  loadModel().catch(() => {});
}

drop.addEventListener('click', () => fileInput.click());
$('#choose')?.addEventListener('click', () => fileInput.click());
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
fileInput.addEventListener('change', () => { handleFiles(fileInput.files); fileInput.value = ''; });

for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); });
for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, () => drop.classList.remove('over'));
// One page-level handler takes every drop (on the zone or anywhere else) so a file is never processed twice.
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => { e.preventDefault(); handleFiles(e.dataTransfer.files); });
fileInput.addEventListener('change', () => document.dispatchEvent(new CustomEvent('unbg:dropped')));

document.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.items || [])].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
  if (files.length) handleFiles(files);
});

// Footer toggle between HD and Fast; shown only where HD can run at all.
function updateQualityToggle() {
  for (const b of document.querySelectorAll('.hd-toggle')) {
    const hd = engineInfo.hd;
    b.textContent = hd ? 'Quality: HD' : 'Quality: Fast';
    b.setAttribute('aria-pressed', String(hd));
    b.title = hd ? 'HD: finer edges, a few seconds per photo. Click for the faster model.' : 'Fast model. Click for HD (computers with a GPU, one extra download).';
  }
}
canHD().then(ok => { for (const b of document.querySelectorAll('.hd-toggle')) { b.hidden = !ok; b.addEventListener('click', async () => {
  const toHD = !engineInfo.hd;
  localStorage.setItem(QUALITY_KEY, toHD ? 'hd' : 'fast');
  if (toHD) localStorage.removeItem(HD_FAILED_KEY);
  await resetModel();
  loadModel().catch(() => {});
}); } });

window.__unbg = { engine: () => enginePromise, inWorker: () => inWorker, info: () => engineInfo, decodeImage, pixelsOf, matteCanvas };   // for testing in the console

// Start downloading the model in the background once the page is idle, so the first photo is quick.
if (location.search.includes('nowarm')) { /* testing: skip warm-up */ }
else if ('requestIdleCallback' in window) requestIdleCallback(() => loadModel().catch(() => {}), { timeout: 4000 });
else setTimeout(() => loadModel().catch(() => {}), 1500);
