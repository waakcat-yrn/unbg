# UnBG — free HD background remover

A static website that removes photo backgrounds at full resolution, for free, with no account,
no watermark and no upload. The AI model runs inside the visitor's browser, so there is no
per-photo server cost.

## Files

- `index.html` — the page (landing copy, drop zone, result cards, FAQ, support section).
- `style.css` — styling, light and dark mode.
- `app.js` — loads the model with Transformers.js, runs it on WebGPU (falls back to CPU), composites the cutout at the original size, renders cards.

## Model

`studioludens/birefnet-lite-512` (BiRefNet lite, MIT licence, ~100 MB fp16).
It is downloaded from the Hugging Face CDN on first use and cached by the browser.

Why this one: it is licensed for commercial use and verified to run on WebGPU in Chrome on a Mac.
The 1024-pixel BiRefNet lite from `onnx-community` fails on WebGPU on machines whose GPU allows
only 10 storage buffers per shader (most Macs), and is too large for the CPU fallback.
`onnx-community/ISNet-ONNX` gives sharper masks at 1024 px and also runs well, but its repo is
tagged AGPL-3.0, so it is left commented out in `app.js` until the licence is checked.

The mask is predicted at 512×512 and then upscaled to the photo's real size, so the download is
always the original resolution. Edges on very large photos are a little softer than a 1024-px model
would give; swapping the model is a one-line change in `MODELS` in `app.js`.

## Backends

`app.js` tries WebGPU fp16, then WebGPU fp32, then WASM (CPU) fp32. A backend that loads but fails
on the first photo is skipped, and the working one is remembered in `localStorage`.
Measured on an Apple-silicon Mac in Chrome: ~1.3 s per photo on WebGPU, ~8 s on CPU.

## Run locally

Any static server works. For example:

    python3 -m http.server 8765 --directory site

then open http://localhost:8765. (Opening `index.html` directly from disk will not work:
ES modules need http.)

## Deploy (free)

Upload the `site/` folder to any static host: Cloudflare Pages, Netlify, Vercel, GitHub Pages.
No build step, no server, no environment variables.

Recommended headers (optional, speeds up WASM multithreading):

    Cross-Origin-Opener-Policy: same-origin
    Cross-Origin-Embedder-Policy: require-corp

## Where the money comes from (no paywall)

Everything stays free and HD. Revenue hooks already in the page:

1. **One ad slot** — `#ad-slot` in `index.html`. Paste your ad network's tag inside it and remove
   the `hidden` attribute. Keep it to one; the "no annoying ads" promise is part of the pitch.
2. **Donations** — the `#donate` link. Point it at a Ko-fi, Buy Me a Coffee, GitHub Sponsors or
   Stripe payment link.
3. **Affiliate upsells** (not built yet) — after a result, a "print this", "make a product photo",
   or stock-background link with a referral code.
4. **Adjacent free tools** (not built yet) — image compressor, resizer, converter. They share this
   codebase, rank for their own search terms, and funnel traffic here.

## Not done yet

- HEIC in Chrome/Firefox (Safari handles it natively).
- Batch download as ZIP.
- Edge refinement / manual touch-up brush.
- Privacy policy and terms pages (needed before adding an ad network).
