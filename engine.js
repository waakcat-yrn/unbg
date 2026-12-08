// engine.js — the background-removal pipeline with no DOM in it: pixel buffers in, a matte out.
// The same code runs inside a Web Worker (the normal case, so the page stays smooth while a photo is
// processed) or on the page itself, in the few browsers where a worker cannot reach the GPU.
import { AutoModel, AutoProcessor, RawImage, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';
import { refineMatte } from './refine.js';
import { embedPhoto, segment } from './magic.js';

env.allowLocalModels = false;

// Models that are licensed for commercial use and verified to run in the browser.
// `logits: true` means the model returns raw values that need a sigmoid.
// Each lists the backends to try in order; a backend that loads but fails on the first photo is skipped too.
export const MODELS = {
  // Fast: everywhere. MIT, ~100 MB fp16, 512×512 input, mask upscaled to the original photo size.
  lite512: { id: 'studioludens/birefnet-lite-512', logits: true, label: 'Fast', backends: [
    { device: 'webgpu', dtype: 'fp16' }, { device: 'webgpu', dtype: 'fp32' }, { device: 'wasm', dtype: 'fp32' },
  ] },
  // HD: the same network at 1024×1024 in an export patched to run on WebGPU (MIT, ~115 MB fp16).
  // Four times the work, so computers with a GPU only; finer edges, and far better at photos with several things in them.
  lite1024: { id: 'jiabins0303/birefnet-lite-1024-webgpu', logits: true, hd: true, label: 'HD', backends: [
    { device: 'webgpu', dtype: 'fp32', model_file_name: 'model_fp16' },   // the file is already fp16; this stops a dtype suffix being added
  ] },
};

/** What the GPU here can do: `gpu` = WebGPU works in this thread, `hd` = it is big enough for the HD model. */
export async function gpuInfo() {
  try {
    const ad = navigator.gpu && await navigator.gpu.requestAdapter();
    return { gpu: !!ad, hd: !!ad && ad.limits.maxStorageBuffersPerShaderStage >= 8 };
  } catch { return { gpu: false, hd: false }; }
}

/**
 * emit(ev) reports back to the page:
 *   { type: 'status', text, pct }      pct: 0..100, 'busy' (working, no measurable progress) or null; `error: true` on failure
 *   { type: 'remember', key, value }   a backend choice to keep in localStorage (value null = forget)
 *   { type: 'hdFailed' }               HD cannot run here; the page should stop asking for it
 * The engine itself has no storage: the page hands its preferences in with configure().
 */
export function createEngine(emit) {
  let MODEL = MODELS.lite512, modelPromise = null, backendUsed = null;
  let prefs = { hd: false, remembered: {} };
  const rememberKey = () => 'unbg.backend.' + MODEL.id;
  const remember = (key, value) => { if (value == null) delete prefs.remembered[key]; else prefs.remembered[key] = value; emit({ type: 'remember', key, value }); };
  const status = (text, pct = null, error = false) => emit({ type: 'status', text, pct, error });
  const info = () => ({ hd: !!MODEL.hd, label: MODEL.label, device: backendUsed?.device, dtype: backendUsed?.dtype });

  function load() {
    if (modelPromise) return modelPromise;
    modelPromise = (async () => {
      const { gpu } = await gpuInfo();
      const order = prefs.hd ? [MODELS.lite1024, MODELS.lite512] : [MODELS.lite512];
      let lastErr;
      for (const m of order) {
        MODEL = m;
        let candidates = m.backends.filter(b => gpu || b.device !== 'webgpu');
        const remembered = prefs.remembered[rememberKey()];
        if (remembered) {
          const i = candidates.findIndex(b => b.device + '/' + b.dtype === remembered);
          if (i > 0) candidates = candidates.slice(i);
        }
        for (const b of candidates) {
          try {
            status(`Loading the ${m.label} model (${b.device})…`, 'busy');
            const files = {};
            let preparing = false;
            const progress_callback = (p) => {
              const prepare = () => { if (!preparing) { preparing = true; status('Preparing the model for your device… the first time can take up to a minute', 'busy'); } };
              if (p.status === 'progress' && p.file) {
                files[p.file] = { ...files[p.file], loaded: p.loaded, total: p.total };
                let loaded = 0, total = 0;
                for (const f of Object.values(files)) { loaded += f.loaded || 0; total += f.total || 0; }
                if (total && loaded < total * 0.995) status(`Downloading the ${m.label} model… ${(loaded / 1048576).toFixed(0)} / ${(total / 1048576).toFixed(0)} MB · one time only, it is kept on your device`, loaded / total * 100);
                else if (total) prepare();
              } else if (p.status === 'done' && p.file) {
                files[p.file] = { ...files[p.file], done: true };
                const all = Object.values(files);
                if (all.every(f => f.done) && all.some(f => (f.total || 0) > 5e6)) prepare();   // the model file itself is on the device: what follows is set-up, with no byte count to show
              } else if (p.status === 'ready') prepare();
            };
            const { device, dtype, ...extra } = b;
            const [model, processor] = await Promise.all([
              AutoModel.from_pretrained(m.id, { device, dtype, ...extra, progress_callback }),
              AutoProcessor.from_pretrained(m.id),
            ]);
            backendUsed = b;
            status(`Ready${m.hd ? ' in HD' : ''}. Drop a photo in the tank.`, 100);
            return { model, processor, backend: b };
          } catch (e) {
            console.warn(`${m.label} on ${b.device}/${b.dtype} failed:`, e);
            lastErr = e;
          }
        }
        if (m.hd) { prefs.hd = false; emit({ type: 'hdFailed' }); console.warn('HD model unavailable here, using the fast one'); }
      }
      modelPromise = null;
      status(`Could not start the model: ${lastErr?.message || lastErr}`, null, true);
      throw lastErr;
    })();
    return modelPromise;
  }

  // Drop the loaded model so the next photo loads afresh (after a quality change or a failure).
  async function reset() {
    const p = modelPromise; modelPromise = null;
    try { const { model } = await p; await model.dispose?.(); } catch {}
  }

  // Runs the model; if this backend cannot execute the graph (GPU limits, out of memory), drop to the next one and retry.
  async function runModel(pixel_values) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const { model, processor, backend } = await load();
      try {
        const inputName = model.sessions?.model?.inputNames?.[0] || 'input_image';
        const out = await model({ [inputName]: pixel_values });
        if (prefs.remembered[rememberKey()] !== backend.device + '/' + backend.dtype) remember(rememberKey(), backend.device + '/' + backend.dtype);
        return { out: out[Object.keys(out)[0]], processor };
      } catch (e) {
        console.warn(`Inference failed on ${MODEL.label} ${backend.device}/${backend.dtype}`, e);
        const next = MODEL.backends[MODEL.backends.indexOf(backend) + 1];
        if (next) remember(rememberKey(), next.device + '/' + next.dtype);
        else if (MODEL.hd) { prefs.hd = false; emit({ type: 'hdFailed' }); }
        else throw e;
        await reset();
      }
    }
  }

  // Runs the model and returns the soft matte at model resolution (values 0..1).
  // On the GPU path the photo is also run mirrored and the stronger of the two mattes kept: errors that
  // depend on where an object sits left-to-right cancel out, and edges get steadier. HD and CPU run once.
  async function predictMatte(image, mirrorToo) {
    const { processor } = await load();
    const { pixel_values } = await processor(image);
    const { out } = await runModel(pixel_values);
    let t = out[0]; if (MODEL.logits) t = t.sigmoid();
    const [, h, w] = t.dims; const a = Float32Array.from(t.data);
    pixel_values.dispose?.(); out.dispose?.(); t.dispose?.();
    if (mirrorToo && !MODEL.hd && backendUsed?.device === 'webgpu') {
      const { pixel_values: pv2 } = await processor(mirrorImage(image));
      const { out: out2 } = await runModel(pv2);
      let t2 = out2[0]; if (MODEL.logits) t2 = t2.sigmoid();
      const d = t2.data;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x, m = d[y * w + (w - 1 - x)]; if (m > a[i]) a[i] = m; }
      pv2.dispose?.(); out2.dispose?.(); t2.dispose?.();
    }
    return { a, w, h };
  }
  function mirrorImage(image) {
    const { data: s, width: W, height: H, channels: C } = image, d = new Uint8ClampedArray(s.length);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * C, j = (y * W + (W - 1 - x)) * C;
      for (let c = 0; c < C; c++) d[j + c] = s[i + c];
    }
    return new RawImage(d, W, H, C);
  }
  // Model-resolution matte → full photo size, as one byte per pixel.
  async function upscaleMatte(a, w, h, W, H) {
    const small = new RawImage(Uint8ClampedArray.from(a, v => v * 255), w, h, 1);
    return (await small.resize(W, H)).data;
  }
  const coverage = (alpha) => { let n = 0; for (let i = 0; i < alpha.length; i++) if (alpha[i] > 128) n++; return n / alpha.length; };

  /** The whole job for one photo (RGBA bytes, W×H): matte at model size → the photo's size → re-fitted to its edges. */
  async function remove(rgba, W, H) {
    const image = new RawImage(rgba, W, H, 4);
    const { a, w, h } = await predictMatte(image, true);
    const alpha = refineMatte(rgba, await upscaleMatte(a, w, h, W, H), W, H);
    return { alpha, coverage: coverage(alpha), ...info() };
  }

  // "Keep everything": the model on its own keeps one subject per picture, so run it again on six
  // overlapping tiles, where each thing is the subject of its own tile, and keep the union of all the mattes.
  async function everything(rgba, W, H, alpha, onTile = () => {}) {
    const union = new Uint8ClampedArray(alpha);
    const cols = 3, rows = 2, ov = .25, total = cols * rows;
    const tw = Math.round(W / (cols - (cols - 1) * ov)), th = Math.round(H / (rows - (rows - 1) * ov));
    let n = 0;
    onTile(0, total);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const x0 = Math.min(Math.round(c * tw * (1 - ov)), W - tw), y0 = Math.min(Math.round(r * th * (1 - ov)), H - th);
      const tile = new Uint8ClampedArray(tw * th * 4);
      for (let y = 0; y < th; y++) tile.set(rgba.subarray(((y0 + y) * W + x0) * 4, ((y0 + y) * W + x0 + tw) * 4), y * tw * 4);
      const { a, w, h } = await predictMatte(new RawImage(tile, tw, th, 4), false);
      const d = await upscaleMatte(a, w, h, tw, th);
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) { const i = (y0 + y) * W + x0 + x, v = d[y * tw + x]; if (v > union[i]) union[i] = v; }
      onTile(++n, total);
    }
    return { alpha: refineMatte(rgba, union, W, H), ...info() };
  }

  // ----- Magic select (editor): the photo is read once per session and kept here, scribbles come and go -----
  const magicSessions = new Map(); let magicSeq = 0;
  async function magicEmbed(rgba, W, H, onText = () => {}) {
    const session = await embedPhoto(rgba, W, H, onText);
    const id = ++magicSeq; magicSessions.set(id, session);
    return { id };
  }
  async function magicSegment(id, points) {
    const session = magicSessions.get(id);
    if (!session) throw new Error('this photo is no longer loaded for Magic select; open the editor again');
    return segment(session, points);
  }
  const magicDrop = (id) => { magicSessions.delete(id); };

  return { magicEmbed, magicSegment, magicDrop, configure(p) { prefs = { hd: !!p.hd, remembered: { ...(p.remembered || {}) } }; }, load: async () => { await load(); return info(); }, reset, remove, everything, info };
}
