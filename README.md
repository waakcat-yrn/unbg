# UnBG — free HD background remover

A static website that removes photo backgrounds at full resolution, for free, with no account,
no watermark and no upload. The AI model runs inside the visitor's browser, so there is no
per-photo server cost.

## Files

- `index.html` — the tool (drop zone, result cards, how it works, short FAQ).
- `guide.html`, `about.html`, `faq.html`, `privacy.html` — content pages. They share the same header and footer markup; there is no build step, so a nav change is edited in each file.
- `style.css` — styling, light and dark mode, content-page typography.
- `site.js` — tiny shared script: marks the current nav item and reveals the donation / contact links when `config.js` has them.
- `app.js` — loads the model with Transformers.js, runs it on WebGPU (falls back to CPU), composites the cutout at the original size, renders cards, loads the ad unit if configured.
- `config.js` — the only file to edit for revenue settings.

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
- Edge refinement / manual touch-up brush.
