import { AutoModel, AutoProcessor, RawImage, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';
import { openEditor, compose } from './editor.js';
import { refineMatte } from './refine.js';

// Models that are licensed for commercial use and verified to run in the browser.
// `logits: true` means the model returns raw values that need a sigmoid.
const MODELS = {
  // Default. MIT. ~100 MB fp16. 512x512 input, mask upscaled to the original photo size.
  birefnet512: { id: 'studioludens/birefnet-lite-512', logits: true },
  // Sharper edges (1024 input) but the ONNX repo is tagged AGPL-3.0: check the licence before enabling.
  // isnet: { id: 'onnx-community/ISNet-ONNX', logits: false },
};
const MODEL = MODELS.birefnet512;

// Tried in order. WebGPU + fp16 is the fast, small path; the others are fallbacks.
// A backend that loads but fails on the first photo is skipped too, and the choice is remembered.
const BACKENDS = [
  { device: 'webgpu', dtype: 'fp16' },
  { device: 'webgpu', dtype: 'fp32' },
  { device: 'wasm',   dtype: 'fp32' },
];
const REMEMBER_KEY = 'unbg.backend.' + MODEL.id;

env.allowLocalModels = false;

const $ = (s, r = document) => r.querySelector(s);
const drop = $('#drop'), fileInput = $('#file'), results = $('#results');
const status = $('#status'), statusText = $('#status-text'), barFill = $('#bar-fill');
const tpl = $('#card-tpl');

// ---------- model loading ----------
let modelPromise = null;
let backendUsed = null;

let statusToken = 0;
function setStatus(text, pct = null, error = false) {
  statusToken++;
  status.hidden = false;
  status.classList.toggle('error', error);
  status.classList.toggle('busy', pct === 'busy');   // 'busy': something is working but has no measurable progress
  statusText.textContent = text;
  if (pct !== null && pct !== 'busy') { const p = `${Math.max(0, Math.min(100, pct))}%`; barFill.style.width = p; const fish = $('#bar-fish'); if (fish) fish.style.left = p; }
}

async function hasWebGPU() {
  try { return !!navigator.gpu && !!(await navigator.gpu.requestAdapter()); } catch { return false; }
}

function loadModel() {
  if (modelPromise) return modelPromise;
  modelPromise = (async () => {
    const gpu = await hasWebGPU();
    let candidates = BACKENDS.filter(b => gpu || b.device !== 'webgpu');
    const remembered = localStorage.getItem(REMEMBER_KEY);
    if (remembered) {
      const i = candidates.findIndex(b => b.device + '/' + b.dtype === remembered);
      if (i > 0) candidates = candidates.slice(i);
    }
    let lastErr;
    for (const b of candidates) {
      try {
        setStatus(`Loading the model (${b.device})…`, 'busy');
        const files = {};
        let preparing = false;
        const progress_callback = (p) => {
          const prepare = () => { if (!preparing) { preparing = true; setStatus('Preparing the model for your device… the first time can take up to a minute', 'busy'); } };
          if (p.status === 'progress' && p.file) {
            files[p.file] = { ...files[p.file], loaded: p.loaded, total: p.total };
            let loaded = 0, total = 0;
            for (const f of Object.values(files)) { loaded += f.loaded || 0; total += f.total || 0; }
            if (total && loaded < total * 0.995) setStatus(`Downloading the model… ${(loaded / 1048576).toFixed(0)} / ${(total / 1048576).toFixed(0)} MB · one time only, it is kept on your device`, loaded / total * 100);
            else if (total) prepare();
          } else if (p.status === 'done' && p.file) {
            files[p.file] = { ...files[p.file], done: true };
            if (Object.values(files).every(f => f.done)) prepare();   // every file is on the device: what follows is set-up, with no byte count to show
          } else if (p.status === 'ready') prepare();
        };
        const [model, processor] = await Promise.all([
          AutoModel.from_pretrained(MODEL.id, { device: b.device, dtype: b.dtype, progress_callback }),
          AutoProcessor.from_pretrained(MODEL.id),
        ]);
        backendUsed = b;
        setStatus('Ready. Drop a photo in the tank.', 100);
        const tok = statusToken;
        setTimeout(() => { if (statusToken === tok) status.hidden = true; }, 1800);
        return { model, processor, backend: b };
      } catch (e) {
        console.warn(`Backend ${b.device}/${b.dtype} failed:`, e);
        lastErr = e;
      }
    }
    modelPromise = null;
    setStatus(`Could not start the model: ${lastErr?.message || lastErr}`, null, true);
    throw lastErr;
  })();
  return modelPromise;
}

// ---------- processing ----------
// Runs the model; if this backend cannot execute the graph (GPU limits, out of memory), drop to the next one and retry.
async function runModel(pixel_values) {
  for (let attempt = 0; attempt < BACKENDS.length; attempt++) {
    const { model, processor, backend } = await loadModel();
    try {
      const inputName = model.sessions?.model?.inputNames?.[0] || 'input_image';
      const out = await model({ [inputName]: pixel_values });
      localStorage.setItem(REMEMBER_KEY, backend.device + '/' + backend.dtype);
      return { out: out[Object.keys(out)[0]], processor };
    } catch (e) {
      console.warn(`Inference failed on ${backend.device}/${backend.dtype}, trying the next backend`, e);
      const idx = BACKENDS.indexOf(backend);
      const next = BACKENDS[idx + 1];
      if (!next) throw e;
      localStorage.setItem(REMEMBER_KEY, next.device + '/' + next.dtype);
      modelPromise = null;
      await model.dispose?.();
    }
  }
}

// Runs the model and returns the soft matte at model resolution (values 0..1).
// On the GPU path the photo is also run mirrored and the two mattes are averaged: errors that depend on
// where an object sits left-to-right cancel out, and edges get steadier. On the CPU path one pass is enough.
async function predictMatte(image, mirrorToo) {
  const { processor } = await loadModel();
  const { pixel_values } = await processor(image);
  const { out } = await runModel(pixel_values);
  let t = out[0]; if (MODEL.logits) t = t.sigmoid();
  const [, h, w] = t.dims; const a = Float32Array.from(t.data);
  pixel_values.dispose?.(); out.dispose?.(); t.dispose?.();
  if (mirrorToo && backendUsed?.device === 'webgpu') {
    const { pixel_values: pv2 } = await processor(mirrorImage(image));
    const { out: out2 } = await runModel(pv2);
    let t2 = out2[0]; if (MODEL.logits) t2 = t2.sigmoid();
    const d = t2.data;
    // keep the stronger of the two: where the passes disagree about an object, averaging would leave it half-transparent
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x, m = d[y * w + (w - 1 - x)]; if (m > a[i]) a[i] = m; }
    pv2.dispose?.(); out2.dispose?.(); t2.dispose?.();
  }
  return { a, w, h };
}
function canvasToRaw(c) { return new RawImage(c.getContext('2d').getImageData(0, 0, c.width, c.height).data, c.width, c.height, 4); }
function rawToCanvas(image) {
  const c = document.createElement('canvas'); c.width = image.width; c.height = image.height;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(image.rgba().data), image.width, image.height), 0, 0);
  return c;
}
function mirrorImage(image) {
  const src = rawToCanvas(image), c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
  const g = c.getContext('2d'); g.translate(c.width, 0); g.scale(-1, 1); g.drawImage(src, 0, 0);
  return canvasToRaw(c);
}
// Model-resolution matte → full photo size, as one byte per pixel.
async function upscaleMatte(a, w, h, W, H) {
  const small = new RawImage(Uint8ClampedArray.from(a, v => v * 255), w, h, 1);
  return (await small.resize(W, H)).data;
}
function matteCanvas(alpha, W, H) {
  const mp = new Uint8ClampedArray(alpha.length * 4);
  for (let i = 0, j = 0; i < alpha.length; i++, j += 4) { mp[j] = mp[j + 1] = mp[j + 2] = 255; mp[j + 3] = alpha[i]; }
  const matte = document.createElement('canvas');
  matte.width = W; matte.height = H;
  matte.getContext('2d').putImageData(new ImageData(mp, W, H), 0, 0);
  return matte;
}
const coverage = (alpha) => { let n = 0; for (let i = 0; i < alpha.length; i++) if (alpha[i] > 128) n++; return n / alpha.length; };

async function removeBackground(file, card) {
  await loadModel();
  const t0 = performance.now();

  const image = await RawImage.fromBlob(file);
  const W = image.width, H = image.height;
  const orig = rawToCanvas(image);
  const { a, w, h } = await predictMatte(image, true);
  // Matte at model resolution → the ORIGINAL size (output stays full HD) → re-fitted to the photo's edges.
  const alpha = refineMatte(orig, await upscaleMatte(a, w, h, W, H), W, H);
  const matte = matteCanvas(alpha, W, H);
  card._alpha = alpha;
  // A single-subject model on a photo full of things keeps the one it finds most striking: offer the slower pass.
  $('.more', card).hidden = coverage(alpha) >= 0.15;

  card._orig = orig;
  card._mask = matte;
  card._cut = compose(orig, matte);
  card._ms = performance.now() - t0;
  await renderCard(card);
  fillAfterRow(card);
  card.classList.add('done');
  document.dispatchEvent(new CustomEvent('unbg:done'));
}

// "Keep everything": the model on its own keeps one subject per picture, so run it again on six
// overlapping tiles, where each thing is the subject of its own tile, and keep the union of all the mattes.
async function keepEverything(card) {
  const orig = card._orig, W = orig.width, H = orig.height;
  const union = new Uint8ClampedArray(card._alpha);
  const cols = 3, rows = 2, ov = .25, total = cols * rows;
  const tw = Math.round(W / (cols - (cols - 1) * ov)), th = Math.round(H / (rows - (rows - 1) * ov));
  const label = $('.spinner span', card);
  card.classList.remove('done'); label.textContent = `Looking for more objects… 0/${total}`;
  $('.more', card).hidden = true;
  const t0 = performance.now();
  let n = 0;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x0 = Math.min(Math.round(c * tw * (1 - ov)), W - tw), y0 = Math.min(Math.round(r * th * (1 - ov)), H - th);
    const g = document.createElement('canvas'); g.width = tw; g.height = th;
    g.getContext('2d').drawImage(orig, x0, y0, tw, th, 0, 0, tw, th);
    const { a, w, h } = await predictMatte(canvasToRaw(g), false);
    const d = await upscaleMatte(a, w, h, tw, th);
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) { const i = (y0 + y) * W + x0 + x, v = d[y * tw + x]; if (v > union[i]) union[i] = v; }
    label.textContent = `Looking for more objects… ${++n}/${total}`;
  }
  const alpha = refineMatte(orig, union, W, H);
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
  $('.meta', card).textContent = `${cut.width}×${cut.height} · ${(blob.size / 1048576).toFixed(1)} MB · ${(card._ms / 1000).toFixed(1)}s on ${backendUsed.device}${card._everything ? ' · everything' : ''}${card._edited ? ' · touched up' : ''}`;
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
    openEditor(card, async (cut) => { card._cut = cut; card._edited = true; await renderCard(card); });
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

window.__unbg = { predictMatte, upscaleMatte, refineMatte, rawToCanvas, canvasToRaw, matteCanvas, RawImage };   // for testing in the console

// Start downloading the model in the background once the page is idle, so the first photo is quick.
if (location.search.includes('nowarm')) { /* testing: skip warm-up */ }
else if ('requestIdleCallback' in window) requestIdleCallback(() => loadModel().catch(() => {}), { timeout: 4000 });
else setTimeout(() => loadModel().catch(() => {}), 1500);
