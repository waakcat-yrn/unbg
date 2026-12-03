import { AutoModel, AutoProcessor, RawImage, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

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

function setStatus(text, pct = null, error = false) {
  status.hidden = false;
  status.classList.toggle('error', error);
  statusText.textContent = text;
  if (pct !== null) barFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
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
        setStatus(`Downloading model (${b.device}, ${b.dtype})…`, 0);
        const files = {};
        const progress_callback = (p) => {
          if (p.status === 'progress' && p.file) {
            files[p.file] = { loaded: p.loaded, total: p.total };
            let loaded = 0, total = 0;
            for (const f of Object.values(files)) { loaded += f.loaded || 0; total += f.total || 0; }
            if (total) setStatus(`Downloading model… ${(loaded / 1048576).toFixed(0)} / ${(total / 1048576).toFixed(0)} MB (cached for next time)`, loaded / total * 100);
          } else if (p.status === 'ready') {
            setStatus('Preparing model for your device…', 100);
          }
        };
        const [model, processor] = await Promise.all([
          AutoModel.from_pretrained(MODEL.id, { device: b.device, dtype: b.dtype, progress_callback }),
          AutoProcessor.from_pretrained(MODEL.id),
        ]);
        backendUsed = b;
        status.hidden = true;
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

async function removeBackground(file, card) {
  const { processor } = await loadModel();
  const t0 = performance.now();

  const image = await RawImage.fromBlob(file);
  const { pixel_values } = await processor(image);
  const { out: output } = await runModel(pixel_values);

  // Alpha matte at model resolution → resize to the ORIGINAL size so output stays full HD.
  let maskT = output[0];
  if (MODEL.logits) maskT = maskT.sigmoid();
  maskT = maskT.mul(255).to('uint8');
  const mask = await RawImage.fromTensor(maskT).resize(image.width, image.height);

  const rgba = image.rgba();
  const px = new Uint8ClampedArray(rgba.data);
  const m = mask.data;
  for (let i = 0, j = 3; i < m.length; i++, j += 4) px[j] = m[i];

  const cut = document.createElement('canvas');
  cut.width = image.width; cut.height = image.height;
  cut.getContext('2d').putImageData(new ImageData(px, image.width, image.height), 0, 0);

  // Free the big tensors as soon as possible.
  pixel_values.dispose?.(); output.dispose?.(); maskT.dispose?.();

  card._cut = cut;
  card._ms = performance.now() - t0;
  await renderCard(card);
  fillAfterRow(card);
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
  $('.meta', card).textContent = `${cut.width}×${cut.height} · ${(blob.size / 1048576).toFixed(1)} MB · ${(card._ms / 1000).toFixed(1)}s on ${backendUsed.device}`;
}

// ---------- revenue hooks (all optional, driven by config.js) ----------
const CFG = Object.assign({ donateUrl: '', adsense: {}, affiliates: [], contactEmail: '' }, window.UNBG_CONFIG || {});
const isUrl = (u) => /^https?:\/\//.test(u || '');

// Donation links inside `root`: point at the URL if set, otherwise hide the "buy us a coffee" bits
// (the nav link still scrolls to #support).
// Until a real URL is configured, the spots show a "[future donation link]" placeholder (prototype mode).
const DONATE_PLACEHOLDER = '[future donation link]';
function applyDonate(root) {
  const hasDonate = isUrl(CFG.donateUrl);
  for (const a of root.querySelectorAll('.donate-link')) {
    if (hasDonate) { a.href = CFG.donateUrl; a.target = '_blank'; a.rel = 'noopener'; }
    else if (!a.closest('nav')) { a.textContent = DONATE_PLACEHOLDER; a.href = '#support'; a.removeAttribute('target'); a.classList.add('placeholder'); }
    else a.removeAttribute('target');
  }
  return hasDonate;
}

function applyConfig() {
  applyDonate(document);

  // Contact link in the footer.
  const hasContact = /@/.test(CFG.contactEmail || '');
  for (const el of document.querySelectorAll('.contact-only')) el.hidden = !hasContact;
  for (const a of document.querySelectorAll('.contact-link')) if (hasContact) a.href = 'mailto:' + CFG.contactEmail;

  // One AdSense unit under the results. Loaded only when both ids are present.
  const { client, slot } = CFG.adsense || {};
  const ad = $('#ad-slot');
  if (ad && client && slot) {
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
}
applyConfig();

// Under a finished result: a thank-you with the donation link, plus any affiliate links.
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
  applyDonate(row);
  row.hidden = false;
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
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
fileInput.addEventListener('change', () => { handleFiles(fileInput.files); fileInput.value = ''; });

for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); });
for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, () => drop.classList.remove('over'));
// One page-level handler takes every drop (on the zone or anywhere else) so a file is never processed twice.
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => { e.preventDefault(); handleFiles(e.dataTransfer.files); });

document.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.items || [])].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
  if (files.length) handleFiles(files);
});

// Start downloading the model in the background once the page is idle, so the first photo is quick.
if (location.search.includes('nowarm')) { /* testing: skip warm-up */ }
else if ('requestIdleCallback' in window) requestIdleCallback(() => loadModel().catch(() => {}), { timeout: 4000 });
else setTimeout(() => loadModel().catch(() => {}), 1500);
