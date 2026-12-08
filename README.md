# UnBG — free HD background remover

A static website that removes photo backgrounds at full resolution, for free, with no account,
no watermark and no upload. The AI model runs inside the visitor's browser, so there is no
per-photo server cost.

## Files

- `index.html` — the tool (drop zone, result cards, how it works, short FAQ).
- `guide.html`, `about.html`, `faq.html`, `privacy.html` — content pages. They share the same header and footer markup; there is no build step, so a nav change is edited in each file.
- `style.css` — styling, light and dark mode, content-page typography.
- `site.js` — tiny shared script: marks the current nav item and reveals the donation / contact links when `config.js` has them.
- `fonts/` — Plus Jakarta Sans (headings) and Hanken Grotesk (body), latin subsets, self-hosted so no font request goes to a third party. Both are under the SIL Open Font License.
- `bg.js` — the pixel aquarium behind every page (see below) and the pixel sprites the home-page demo strip reuses.
- HD mode: on computers whose GPU reports at least 8 storage buffers per shader stage, the engine loads `jiabins0303/birefnet-lite-1024-webgpu` (the same network at 1024 px, MIT, ~115 MB) instead of the 512 px model; phones, WebAssembly and any failure fall back to the fast model, and a footer toggle overrides the choice. BEN2 was tried and is blocked by a WebGPU LayerNorm shader bug in onnxruntime-web 1.2x.
- `engine.js` — the whole pipeline with no DOM in it (model loading and backend fallback, the mirrored pass, the tiled "Keep everything" pass, the matte refinement). `worker.js` runs it in a Web Worker so the page never freezes while a photo is processed; `app.js` falls back to running the engine on the page only where the page has WebGPU and the worker does not.
- `refine.js` — guided-filter refinement of the matte at full resolution, on raw RGBA bytes.
- `magic.js` — Magic select for the editor: SlimSAM (Apache-2.0, ~38 MB, loaded on first use) turns a scribble into an exact object mask; the photo is embedded once per edit session. It also runs inside the worker (through `engine.js`), so the editor never freezes while the photo is read.
- `editor.js` — the Touch up editor: erase / restore brushes on the alpha matte, undo, zoom; recomposes only the brushed rectangle so large photos stay responsive.
- `app.js` — decodes the photo, hands its pixels to the engine (worker or page), composites the cutout at the original size, renders cards, keeps the quality/backends preferences in localStorage, loads the ad unit if configured.
- `config.js` — the only file to edit for revenue settings.

## Look and feel

Black background with a slow aurora glow (pure CSS) and a pixel-art aquarium drawn on a low-resolution
canvas (`bg.js`, one aquarium pixel = 3 CSS pixels, scaled with `image-rendering: pixelated`).
Fish, jellyfish and a sea turtle swim behind the content. Interactions: animals swim away from the
pointer (and from a file being dragged over the page), a click or tap on empty space drops food that the
nearest fish race to, clicking a fish startles it, and a finished cutout sends up bubbles. The
"Fish: on/off" button in the footer turns it off (remembered in `localStorage`); `prefers-reduced-motion`
shows a single still frame; the loop pauses in background tabs. The sprites are small text grids at the
top of `bg.js`, so adding an animal is a matter of drawing one.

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
would give; swapping the model is a one-line change in `MODELS` in `engine.js`.

## Backends

`engine.js` tries WebGPU fp16, then WebGPU fp32, then WASM (CPU) fp32. A backend that loads but fails
on the first photo is skipped, and the working one is remembered in `localStorage`.
Measured on an Apple-silicon Mac in Chrome: ~1.3 s per photo on WebGPU, ~8 s on CPU.

## Run locally

Any static server works. For example:

    python3 -m http.server 8765 --directory site

then open http://localhost:8765. (Opening `index.html` directly from disk will not work:
ES modules need http.)

## Deploy (free)

Live at https://unbg.now (GitHub Pages with a custom domain; the `CNAME` file holds the domain, DNS at the registrar points `@` to GitHub's four A records and `www` to `waakcat-yrn.github.io`).

Upload the `site/` folder to any static host: Cloudflare Pages, Netlify, Vercel, GitHub Pages.
No build step, no server, no environment variables.

Recommended headers (optional, speeds up WASM multithreading):

    Cross-Origin-Opener-Policy: same-origin
    Cross-Origin-Embedder-Policy: require-corp

## Where the money comes from (no paywall)

Everything stays free and HD. All revenue hooks live in one file, `config.js`; nothing else needs editing:

| Setting | What it does | Where to get it |
|---|---|---|
| `donateUrl` | Reveals the "Keep it free ♥" / "buy us a coffee" links in the header, the support section and under every result. While empty they are hidden. | Ko-fi, Buy Me a Coffee, GitHub Sponsors, Liberapay, or a Stripe Payment Link. |
| `adsense.client` + `adsense.slot` | Shows one responsive AdSense unit directly under the results. Nothing loads until both are set. | Google AdSense: apply with the live URL, then create one display ad unit. |
| `affiliates` | A row of sponsored links under each finished result ("Print it on a mug", "Add a background in Canva"). | Printful, Printify, Canva, Shutterstock or any affiliate programme. |
| `contactEmail` | Adds a Contact link to the footer and privacy page. | Any address you are happy to publish. |

`privacy.html` already describes ads, affiliate links and donations, which ad networks require before approval.
`robots.txt` and `sitemap.xml` list all five pages; submit the sitemap in Google Search Console.

Not built yet, in order of likely payoff:

1. **Adjacent free tools** (compressor, resizer, converter) sharing this codebase: each ranks for its own searches and funnels here.
2. **A custom domain**: the GitHub subdomain is fine to start, but a real domain ranks and converts better.
3. **"Use this as a product photo" flows** aimed at Etsy, eBay and Amazon sellers, who convert best on affiliate links.

## Not done yet

- HEIC in Chrome/Firefox (Safari handles it natively).
- Batch download as ZIP.
