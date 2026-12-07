// magic.js — "Magic select" for the touch-up editor: promptable segmentation (a slimmed Segment Anything
// model, Apache-2.0) that turns a rough scribble over an object into that object's exact outline.
// The photo is read once per editing session (the expensive step); each scribble after that is quick.
// Like everything else on the site it runs in the browser; the model is downloaded once and cached.
import { SamModel, AutoProcessor, RawImage, Tensor } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

const ID = 'Xenova/slimsam-77-uniform';
const BACKENDS = [{ device: 'webgpu', dtype: 'fp32' }, { device: 'wasm', dtype: 'fp32' }];
let loading = null;

/** Loads the model once. onProgress(text) reports what is happening. */
export function loadMagic(onProgress = () => {}) {
  if (loading) return loading;
  loading = (async () => {
    const gpu = !!navigator.gpu && !!(await navigator.gpu.requestAdapter().catch(() => null));
    let lastErr;
    for (const b of BACKENDS) {
      if (b.device === 'webgpu' && !gpu) continue;
      try {
        const files = {};
        const progress_callback = (p) => {
          if (p.status === 'progress' && p.file) {
            files[p.file] = p;
            let loaded = 0, total = 0;
            for (const f of Object.values(files)) { loaded += f.loaded || 0; total += f.total || 0; }
            if (total) onProgress(`Downloading the magic model… ${(loaded / 1048576).toFixed(0)} / ${(total / 1048576).toFixed(0)} MB, one time only`);
          }
        };
        onProgress('Loading the magic model…');
        const [model, processor] = await Promise.all([
          SamModel.from_pretrained(ID, { device: b.device, dtype: b.dtype, progress_callback }),
          AutoProcessor.from_pretrained(ID),
        ]);
        return { model, processor, backend: b };
      } catch (e) { console.warn('magic backend failed', b, e); lastErr = e; }
    }
    loading = null;
    throw lastErr;
  })();
  return loading;
}

function canvasToRaw(c) { return new RawImage(c.getContext('2d').getImageData(0, 0, c.width, c.height).data, c.width, c.height, 4); }

/** Reads the photo once; returns a session that `segment` can be called on many times. */
export async function embedPhoto(orig, onProgress = () => {}) {
  const { model, processor } = await loadMagic(onProgress);
  onProgress('Reading the photo… a few seconds');
  const inputs = await processor(canvasToRaw(orig));
  const embeddings = await model.get_image_embeddings(inputs);
  return { model, processor, inputs, embeddings, W: orig.width, H: orig.height };
}

/** points: [{x, y}] in photo pixels, all on the object. Returns { mask: Uint8Array(W*H) of 0/255, score, box }. */
export async function segment(session, points) {
  const { model, processor, inputs, embeddings, W, H } = session;
  const [rh, rw] = inputs.reshaped_input_sizes[0];
  const flat = [];
  for (const p of points) flat.push(p.x * rw / W, p.y * rh / H);
  const input_points = new Tensor('float32', flat, [1, 1, points.length, 2]);
  const input_labels = new Tensor('int64', new BigInt64Array(points.length).fill(1n), [1, 1, points.length]);
  const out = await model({ ...embeddings, input_points, input_labels });
  const masks = await processor.post_process_masks(out.pred_masks, inputs.original_sizes, inputs.reshaped_input_sizes);
  const scores = Array.from(out.iou_scores.data);
  let best = 0; for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
  const m = masks[0][0];                   // [3, H, W]
  const n = W * H, src = m.data.subarray ? m.data.subarray(best * n, (best + 1) * n) : m.data.slice(best * n, (best + 1) * n);
  const mask = new Uint8Array(n);
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; if (!src[i]) continue;
    mask[i] = 255; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return { mask, score: scores[best], box: x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 } };
}
