// Tests for the overlay volume script (SWIRL-359) and its stream tap (SWIRL-363) with plain DOM and Web Audio mocks.
// Run: node --test scripts/dev/overlay-sound/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SCRIPT = readFileSync(new URL('../../../mobile/android/app/src/main/res/raw/overlay_gain.js', import.meta.url), 'utf8');

// The script's nodes behind a page node: pre (unity) -> local (gain g) -> destination.
function chain(source) {
  const pre = [...source.out][0];
  return { pre, local: [...pre.out].find((n) => n.constructor.name === 'GainNode') };
}

// One onaudioprocess block with these channels (Float32Arrays).
function block(proc, chans) {
  proc.onaudioprocess({ inputBuffer: { numberOfChannels: chans.length, length: chans[0].length, getChannelData: (c) => chans[c] } });
}

// A fresh window with the mocks, the script run in it at "document start".
function page({ rejectBuffers = false } = {}) {
  const listeners = {};
  const contexts = []; // every AudioContext made, the page's and the script's
  const used = new WeakSet(); // a media element takes one source node, ever (like a browser)
  // Capture listeners per target: window, or a shadow root.
  class ShadowRoot {
    constructor() { this.listeners = {}; }
    addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
    dispatch(type, target) { (this.listeners[type] || []).forEach((f) => f({ type, target })); }
  }
  class Element {
    attachShadow() { return new ShadowRoot(); }
  }
  class HTMLMediaElement extends Element {
    constructor() { super(); this._v = 1; this._src = ''; this.paused = true; this.crossOrigin = null; this.currentSrc = ''; }
    play() { this.paused = false; return Promise.resolve(); }
  }
  // The native setters: volume throws out of range, like a browser.
  Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
    configurable: true, enumerable: true,
    get() { return this._v; },
    set(v) { v = Number(v); if (!(v >= 0 && v <= 1)) throw new RangeError('IndexSizeError'); this._v = v; },
  });
  Object.defineProperty(HTMLMediaElement.prototype, 'src', {
    configurable: true, enumerable: true,
    get() { return this._src; },
    set(v) { this._src = String(v); },
  });
  class HTMLAudioElement extends HTMLMediaElement {}
  // Like the browser's: sets src without the JS setter.
  function Audio(src) {
    if (!new.target) throw new TypeError("Please use the 'new' operator");
    const a = new HTMLAudioElement();
    if (src) a._src = src;
    return a;
  }
  Audio.prototype = HTMLAudioElement.prototype;
  class Document {
    createElement(tag) { return tag === 'audio' ? new HTMLAudioElement() : new Element(); }
  }

  class AudioNode {
    constructor(ctx) { this.context = ctx; this.out = new Set(); }
    connect(d) { this.out.add(d); return d; }
    disconnect(d) {
      if (d === undefined) { this.out.clear(); return; }
      if (!this.out.has(d)) throw new Error('InvalidAccessError');
      this.out.delete(d);
    }
  }
  class AudioDestinationNode extends AudioNode {}
  class GainNode extends AudioNode {
    constructor(c) { super(c); this.gain = { value: 1, setTargetAtTime: (v) => { this.gain.value = v; } }; }
  }
  class MediaElementAudioSourceNode extends AudioNode {
    constructor(ctx, opts) {
      if (used.has(opts.mediaElement)) throw new Error('InvalidStateError');
      used.add(opts.mediaElement);
      super(ctx);
      this.mediaElement = opts.mediaElement;
    }
  }
  class ScriptProcessorNode extends AudioNode {
    constructor(c, size) { super(c); this.bufferSize = size; this.onaudioprocess = null; }
  }
  class BaseAudioContext {
    constructor() { this.destination = new AudioDestinationNode(this); this.currentTime = 0; this.sampleRate = 48000; }
    createGain() { return new GainNode(this); }
  }
  class AudioContext extends BaseAudioContext {
    constructor(opts) {
      super();
      if (opts && opts.sampleRate) this.sampleRate = opts.sampleRate;
      this.state = 'running'; this.procs = []; this.onState = []; contexts.push(this);
    }
    addEventListener(t, f) { if (t === 'statechange') this.onState.push(f); }
    close() { this.state = 'closed'; this.onState.forEach((f) => f()); return Promise.resolve(); }
    createMediaElementSource(el) { return new MediaElementAudioSourceNode(this, { mediaElement: el }); }
    createScriptProcessor(size) { const p = new ScriptProcessorNode(this, size); this.procs.push(p); return p; }
    resume() { this.state = 'running'; return Promise.resolve(); }
  }
  class OfflineAudioContext extends BaseAudioContext {}

  const posted = [];
  let toPage = null;
  const w = {
    Element, Document, HTMLMediaElement, HTMLAudioElement, Audio, AudioNode, AudioDestinationNode, GainNode,
    MediaElementAudioSourceNode, BaseAudioContext, AudioContext, OfflineAudioContext, URL,
    location: { href: 'https://overlay.test/w/1', origin: 'https://overlay.test' },
    addEventListener: (t, f) => { (listeners[t] ||= []).push(f); },
    swOverlaySound: {
      addEventListener: (t, f) => { toPage = f; },
      postMessage: (m) => { if (rejectBuffers && typeof m !== 'string') throw new TypeError('string only'); posted.push(m); },
    },
  };
  w.window = w;
  vm.createContext(w);
  vm.runInContext(SCRIPT, w);
  return {
    w,
    posted,
    contexts,
    pcm: () => posted.filter((m) => typeof m !== 'string'),
    answer: (gain) => toPage({ data: String(gain) }),
    fire: (type, event) => (listeners[type] || []).forEach((f) => f(event)),
  };
}

test('silent before the app answers, hello posted once', () => {
  const { w, posted } = page();
  assert.deepEqual(posted, ['hello']);
  const a = new w.HTMLAudioElement();
  a.play();
  assert.equal(a._v, 0);
  assert.equal(a.volume, 1, 'the page reads its own value');
});

test('a gain change re-scales live elements; the getter keeps the page value', () => {
  const { w, answer } = page();
  const a = new w.HTMLAudioElement();
  a.volume = 0.5;
  answer(0.25);
  assert.equal(a._v, 0.125);
  assert.equal(a.volume, 0.5);
  answer(1);
  assert.equal(a._v, 0.5);
  assert.throws(() => { a.volume = 2; }, RangeError);
  answer('junk');
  assert.equal(a._v, 0.5);
});

test('a shadow root from attachShadow gets the capture listeners', () => {
  const { w, answer } = page();
  answer(0.5);
  const root = new w.Element().attachShadow({ mode: 'closed' });
  assert.ok(root.listeners.loadstart && root.listeners.play && root.listeners.playing);
  const el = new w.HTMLAudioElement();
  root.dispatch('loadstart', el);
  assert.equal(el._v, 0.5);
});

test('an element from createElement is scaled without play() or the src setter', () => {
  const { w, answer } = page();
  answer(0.25);
  const el = new w.Document().createElement('audio');
  assert.equal(el._v, 0.25);
  assert.equal(el.volume, 1);
  assert.ok(new w.Document().createElement('div') instanceof w.Element);
});

test('detached autoplay elements: new Audio(url) and a src set from script', () => {
  const { w, answer } = page();
  answer(0.25);
  const a = new w.Audio('beep.wav');
  assert.equal(a._v, 0.25);
  assert.equal(a.src, 'beep.wav');
  assert.ok(a instanceof w.Audio && a instanceof w.HTMLAudioElement);
  assert.equal(w.Audio.name, 'Audio');
  assert.equal(w.Audio.prototype, w.HTMLAudioElement.prototype);
  assert.throws(() => w.Audio('x.wav'), TypeError, 'without new it throws, like the native one');
  const b = new w.HTMLAudioElement();
  b.src = 'alert.mp3';
  assert.equal(b._v, 0.25);
  assert.equal(b.src, 'alert.mp3');
});

test('an element routed into Web Audio is scaled once, by the context gain', () => {
  const { w, answer } = page();
  answer(0.25);
  const ctx = new w.AudioContext();
  const a = new w.Audio('beep.wav');
  a.volume = 0.5;
  assert.equal(a._v, 0.125);
  const source = ctx.createMediaElementSource(a);
  assert.equal(a._v, 0.5, 'native volume back to the page value');
  source.connect(ctx.destination);
  const { local: gain } = chain(source);
  assert.equal(gain.gain.value, 0.25);
  answer(1);
  assert.equal(a._v, 0.5);
  a.volume = 0.2;
  assert.equal(a._v, 0.2);
  // The constructor form too.
  const b = new w.Audio('b.wav');
  const node = new w.MediaElementAudioSourceNode(ctx, { mediaElement: b });
  assert.ok(node instanceof w.MediaElementAudioSourceNode);
  answer(0.5);
  assert.equal(b._v, 1);
});

test('one pre + local gain per context; OfflineAudioContext untouched; disconnect maps to pre', () => {
  const { w, answer, posted } = page();
  const ctx = new w.AudioContext();
  const one = new w.AudioNode(ctx);
  const two = new w.AudioNode(ctx);
  assert.equal(one.connect(ctx.destination), ctx.destination);
  two.connect(ctx.destination);
  const { pre, local: gain } = chain(one);
  assert.equal([...two.out][0], pre);
  assert.equal(pre.gain.value, 1, 'pre is unity: the tap gets the full signal');
  assert.deepEqual([...gain.out], [ctx.destination]);
  assert.equal(gain.gain.value, 0, 'silent before the app answers');
  answer(0.5);
  assert.equal(gain.gain.value, 0.5);
  assert.deepEqual(posted, ['hello', 'hello'], 'hello again after an applied change, not after the same gain');
  answer(0.5);
  assert.deepEqual(posted, ['hello', 'hello']);
  one.disconnect(ctx.destination);
  assert.equal(one.out.size, 0);
  const off = new w.OfflineAudioContext();
  const o = new w.AudioNode(off);
  o.connect(off.destination);
  assert.equal([...o.out][0], off.destination);
});

test('bye on pagehide, hello again after a back/forward cache restore', () => {
  const { posted, fire } = page();
  fire('pagehide', {});
  fire('pageshow', { persisted: false });
  fire('pageshow', { persisted: true });
  assert.deepEqual(posted, ['hello', 'bye', 'hello']);
});

const tapOn = (p) => p.answer('tap:1');
const tapOff = (p) => p.answer('tap:0');

test('tap off (default): no processor, no routing, no PCM', () => {
  const p = page();
  const { w } = p;
  p.answer(0.5);
  const a = new w.Audio('https://overlay.test/beep.wav');
  a.play();
  assert.equal(p.contexts.length, 0, 'no context of our own');
  const ctx = new w.AudioContext();
  new w.AudioNode(ctx).connect(ctx.destination);
  assert.equal(ctx.procs.length, 0);
  tapOff(p);
  assert.deepEqual(p.posted, ['hello', 'hello'], 'tap messages are not gains: no hello for them');
  assert.equal(a._v, 0.5, 'still scaled as an element, not routed');
});

test('tap on: the stream gets the signal before the local gain, header and Int16 clipping right', () => {
  const p = page(); // gain stays 0: the phone plays nothing
  const { w } = p;
  const ctx = new w.AudioContext();
  const src = new w.AudioNode(ctx);
  src.connect(ctx.destination);
  tapOn(p);
  const proc = ctx.procs[0];
  assert.equal(proc.bufferSize, 2048);
  const { pre, local } = chain(src);
  assert.ok(pre.out.has(proc) && local.gain.value === 0);
  assert.equal([...proc.out][0].gain.value, 0, 'processor output goes to a zero gain');
  block(proc, [Float32Array.from([1, -1, 0.5, 0]), Float32Array.from([2, -2, -0.5, 1e-3])]);
  const [m] = p.pcm();
  const v = new DataView(m);
  assert.equal(m.byteLength, 8 + 4 * 2 * 2);
  assert.deepEqual([v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3), v.getUint32(4, true)], [1, 2, 0, 0, 48000]);
  const s = Array.from({ length: 8 }, (_, i) => v.getInt16(8 + i * 2, true));
  assert.deepEqual(s, [32767, 32767, -32768, -32768, 16384, -16384, 0, 33]);
});

test('silent blocks are not sent; mono stays mono; at most 4096 frames', () => {
  const p = page();
  const { w } = p;
  const ctx = new w.AudioContext();
  new w.AudioNode(ctx).connect(ctx.destination);
  tapOn(p);
  const proc = ctx.procs[0];
  block(proc, [new Float32Array(2048), new Float32Array(2048)]);
  block(proc, [new Float32Array(2048).fill(5e-5)]);
  assert.equal(p.pcm().length, 0);
  block(proc, [new Float32Array(8192).fill(0.25)]);
  const v = new DataView(p.pcm()[0]);
  assert.equal(v.getUint8(1), 1);
  assert.equal(v.byteLength, 8 + 4096 * 2);
});

test('page-side cap: no more than about one message per 5 ms', () => {
  const p = page();
  const { w } = p;
  const ctx = new w.AudioContext();
  new w.AudioNode(ctx).connect(ctx.destination);
  tapOn(p);
  const t0 = Date.now();
  for (let i = 0; i < 50; i++) block(ctx.procs[0], [new Float32Array(1024).fill(0.1)]);
  const n = p.pcm().length;
  assert.ok(n >= 21 && n <= 21 + Math.ceil((Date.now() - t0) / 5), `sent ${n}`); // a burst of 20, plus time passing
});

test('tap:0 disconnects the processor and stops messages; a new context gets the tap while on', () => {
  const p = page();
  const { w } = p;
  const ctx = new w.AudioContext();
  const src = new w.AudioNode(ctx);
  src.connect(ctx.destination);
  tapOn(p);
  const proc = ctx.procs[0];
  tapOff(p);
  const { pre } = chain(src);
  assert.ok(!pre.out.has(proc) && proc.out.size === 0);
  block(proc, [new Float32Array(16).fill(0.5)]);
  assert.equal(p.pcm().length, 0);
  tapOn(p);
  assert.equal(ctx.procs.length, 1, 'the same processor is reconnected');
  assert.ok(pre.out.has(proc) && proc.out.size === 1);
  const later = new w.AudioContext();
  new w.AudioNode(later).connect(later.destination);
  assert.equal(later.procs.length, 1);
  src.disconnect(ctx.destination);
  assert.equal(src.out.size, 0, 'disconnect(destination) still works');
});

test('tap on routes media elements once; the page gets our node back without a throw', () => {
  const p = page();
  const { w } = p;
  p.answer(0.25);
  const playing = new w.Audio('beep.wav');
  playing.volume = 0.5;
  playing.play();
  const idle = new w.Audio('idle.wav');
  tapOn(p);
  assert.equal(p.contexts.length, 1, 'our one shared context');
  const own = p.contexts[0];
  assert.equal(playing._v, 0.5, 'routed: own volume, the context gain scales it');
  assert.equal(idle._v, 0.25, 'not playing: not routed yet');
  idle.play();
  assert.equal(idle._v, 1);
  const page1 = new w.AudioContext();
  const node = page1.createMediaElementSource(playing);
  assert.equal(node.context, own);
  assert.equal(new w.MediaElementAudioSourceNode(page1, { mediaElement: playing }), node);
  assert.equal(node.connect(page1.destination), page1.destination, 'ignored, no throw');
  node.disconnect(page1.destination);
  const { pre, local } = chain(node);
  assert.equal(local.gain.value, 0.25);
  assert.equal(own.procs.length, 1);
  assert.ok(pre.out.has(own.procs[0]));
  // Cross-origin without CORS would go silent in Web Audio: left alone. With crossOrigin it is routed.
  const far = new w.Audio('https://cdn.other.test/a.mp3');
  far.play();
  assert.equal(far._v, 0.25);
  const cors = new w.Audio('https://cdn.other.test/b.mp3');
  cors.crossOrigin = 'anonymous';
  cors.play();
  assert.equal(cors._v, 1);
  // An element the page routed itself stays the page's.
  tapOff(p);
  const mine = new w.Audio('m.wav');
  const pageNode = page1.createMediaElementSource(mine);
  tapOn(p);
  mine.play();
  assert.equal(pageNode.context, page1);
});

test('our context is resumed on play when suspended', () => {
  const p = page();
  const { w } = p;
  tapOn(p);
  const a = new w.Audio('a.wav');
  a.play();
  const own = p.contexts[0];
  own.state = 'suspended';
  a.play();
  assert.equal(own.state, 'running');
});

test('a bridge that refuses ArrayBuffers ends the tap in that frame, silently', () => {
  const p = page({ rejectBuffers: true });
  const { w } = p;
  const ctx = new w.AudioContext();
  const src = new w.AudioNode(ctx);
  src.connect(ctx.destination);
  tapOn(p);
  const proc = ctx.procs[0];
  assert.doesNotThrow(() => block(proc, [new Float32Array(16).fill(0.5)]));
  assert.ok(!chain(src).pre.out.has(proc));
  tapOn(p);
  assert.ok(!chain(src).pre.out.has(proc), 'stays off');
});

test('stream id per tapped context in order of first tap; a 5th context is not tapped', () => {
  const p = page();
  const { w } = p;
  const ctxs = Array.from({ length: 5 }, () => new w.AudioContext());
  new w.AudioNode(ctxs[0]).connect(ctxs[0].destination);
  tapOn(p);
  for (const c of ctxs.slice(1)) new w.AudioNode(c).connect(c.destination);
  assert.deepEqual(ctxs.map((c) => c.procs.length), [1, 1, 1, 1, 0]);
  tapOff(p);
  tapOn(p);
  for (const c of [ctxs[3], ctxs[0]]) block(c.procs[0], [new Float32Array(8).fill(0.5)]);
  assert.deepEqual(p.pcm().map((m) => new DataView(m).getUint8(2)), [3, 0], 'ids kept across tap off/on');
});

test('processor size from the context rate: a block stays at most ~64 ms', () => {
  const size = (rate) => {
    const p = page();
    const c = new p.w.AudioContext({ sampleRate: rate });
    new p.w.AudioNode(c).connect(c.destination);
    tapOn(p);
    return c.procs[0].bufferSize;
  };
  assert.deepEqual([8000, 12000, 16000, 22050, 24000, 44100, 48000, 96000].map(size), [256, 256, 512, 512, 512, 2048, 2048, 2048]);
});

test('closed contexts are skipped and free their stream id', () => {
  const p = page();
  const { w } = p;
  const live = (c) => { new w.AudioNode(c).connect(c.destination); return c; };
  const dead = Array.from({ length: 4 }, () => live(new w.AudioContext()));
  dead.forEach((c) => c.close());
  tapOn(p);
  assert.deepEqual(dead.map((c) => c.procs.length), [0, 0, 0, 0], 'closed before the tap: skipped');
  const ctxs = Array.from({ length: 5 }, () => live(new w.AudioContext()));
  assert.deepEqual(ctxs.map((c) => c.procs.length), [1, 1, 1, 1, 0], 'the 4 closed ones took no id');
  ctxs[2].close();
  const next = live(new w.AudioContext());
  assert.equal(next.procs.length, 1, 'closed after its tap: the slot is free again');
  block(next.procs[0], [new Float32Array(8).fill(0.5)]);
  assert.equal(new DataView(p.pcm()[0]).getUint8(2), 2);
});
