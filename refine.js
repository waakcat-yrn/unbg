// refine.js — edge-aware clean-up of a soft matte.
// The model works at 512×512, so its matte is blurry once stretched over a 4000-pixel photo. A guided
// filter (He, Sun & Tang) re-fits the matte to the photo's own edges: it is cheap (O(pixels)), keeps soft
// transitions where the photo is soft, and snaps the cut to hard edges where the photo has them.

/** @param {HTMLCanvasElement} orig the photo
 *  @param {Uint8ClampedArray} alpha matte, one byte per pixel
 *  @returns {Uint8ClampedArray} refined matte, same size */
export function refineMatte(orig, alpha, W, H, { work = 1000, radius = 350, eps = 0.0003, trim = 0.06 } = {}) {
  const s = Math.max(1, Math.round(Math.min(W, H) / work));       // coefficients are solved at ~`work` px (fast guided filter)
  const w = Math.ceil(W / s), h = Math.ceil(H / s);
  const R = Math.max(2, Math.round(Math.min(W, H) / radius));     // window radius in photo pixels
  const r = Math.max(1, Math.round(R / s));
  // guide: luminance 0..1 at full resolution
  const px = orig.getContext('2d').getImageData(0, 0, W, H).data;
  const I = new Float32Array(W * H);
  for (let i = 0, j = 0; i < W * H; i++, j += 4) I[i] = (px[j] * 0.299 + px[j + 1] * 0.587 + px[j + 2] * 0.114) / 255;
  // downsample guide and matte by block averaging
  const Il = new Float32Array(w * h), Pl = new Float32Array(w * h), cnt = new Float32Array(w * h);
  for (let y = 0; y < H; y++) { const yl = (y / s) | 0; for (let x = 0; x < W; x++) { const k = yl * w + ((x / s) | 0), i = y * W + x; Il[k] += I[i]; Pl[k] += alpha[i] / 255; cnt[k]++; } }
  for (let k = 0; k < w * h; k++) { Il[k] /= cnt[k]; Pl[k] /= cnt[k]; }
  const box = (src) => boxFilter(src, w, h, r);
  const mI = box(Il), mP = box(Pl);
  const II = new Float32Array(w * h), IP = new Float32Array(w * h);
  for (let k = 0; k < w * h; k++) { II[k] = Il[k] * Il[k]; IP[k] = Il[k] * Pl[k]; }
  const cI = box(II), cIP = box(IP);
  const a = new Float32Array(w * h), b = new Float32Array(w * h);
  for (let k = 0; k < w * h; k++) { const v = cI[k] - mI[k] * mI[k], c = cIP[k] - mI[k] * mP[k]; a[k] = c / (v + eps); b[k] = mP[k] - a[k] * mI[k]; }
  const mA = box(a), mB = box(b);
  // bilinearly upsample the coefficients and apply them to the full-resolution guide
  const out = new Uint8ClampedArray(W * H);
  for (let y = 0; y < H; y++) {
    const fy = Math.min(h - 1, Math.max(0, (y + 0.5) / s - 0.5)), y0 = Math.floor(fy), y1 = Math.min(h - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = Math.min(w - 1, Math.max(0, (x + 0.5) / s - 0.5)), x0 = Math.floor(fx), x1 = Math.min(w - 1, x0 + 1), tx = fx - x0;
      const k00 = y0 * w + x0, k01 = y0 * w + x1, k10 = y1 * w + x0, k11 = y1 * w + x1;
      const A = (mA[k00] * (1 - tx) + mA[k01] * tx) * (1 - ty) + (mA[k10] * (1 - tx) + mA[k11] * tx) * ty;
      const B = (mB[k00] * (1 - tx) + mB[k01] * tx) * (1 - ty) + (mB[k10] * (1 - tx) + mB[k11] * tx) * ty;
      const i = y * W + x;
      const q = (A * I[i] + B - trim) / (1 - 2 * trim);           // trim the faint haze either side of the edge
      out[i] = q <= 0 ? 0 : q >= 1 ? 255 : q * 255;
    }
  }
  return out;
}

// Mean over a (2r+1)² window, via a summed-area table; windows shrink at the borders.
function boxFilter(src, w, h, r) {
  const W1 = w + 1, sat = new Float64Array(W1 * (h + 1));
  for (let y = 1; y <= h; y++) { let row = 0; for (let x = 1; x <= w; x++) { row += src[(y - 1) * w + x - 1]; sat[y * W1 + x] = sat[(y - 1) * W1 + x] + row; } }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      out[y * w + x] = (sat[y1 * W1 + x1] - sat[y0 * W1 + x1] - sat[y1 * W1 + x0] + sat[y0 * W1 + x0]) / ((y1 - y0) * (x1 - x0));
    }
  }
  return out;
}
