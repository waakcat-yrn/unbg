// worker.js — runs engine.js off the page. Messages in: { id, op, args }; out: { type: 'result' | 'error' | 'event' | 'progress', ... }.
import { createEngine, gpuInfo } from './engine.js';

const engine = createEngine((ev) => postMessage({ type: 'event', ev }));

onmessage = async ({ data: { id, op, args = {} } }) => {
  try {
    let result = null, transfer = [];
    switch (op) {
      case 'hello': result = await gpuInfo(); break;
      case 'configure': engine.configure(args.prefs); break;
      case 'load': result = await engine.load(); break;
      case 'reset': await engine.reset(); break;
      case 'remove': result = await engine.remove(new Uint8ClampedArray(args.rgba), args.W, args.H); transfer = [result.alpha.buffer]; break;
      case 'everything':
        result = await engine.everything(new Uint8ClampedArray(args.rgba), args.W, args.H, new Uint8ClampedArray(args.alpha), (n, total) => postMessage({ type: 'progress', id, n, total }));
        transfer = [result.alpha.buffer]; break;
      case 'magicEmbed': result = await engine.magicEmbed(new Uint8ClampedArray(args.rgba), args.W, args.H, (text) => postMessage({ type: 'progress', id, text })); break;
      case 'magicSegment': result = await engine.magicSegment(args.id, args.points); transfer = [result.mask.buffer]; break;
      case 'magicDrop': engine.magicDrop(args.id); break;
      default: throw new Error(`unknown op ${op}`);
    }
    postMessage({ type: 'result', id, result }, transfer);
  } catch (e) {
    postMessage({ type: 'error', id, message: e?.message || String(e) });
  }
};
