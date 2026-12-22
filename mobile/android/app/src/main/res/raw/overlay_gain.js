// Overlay sound volume (SWIRL-359), injected at document start in every frame of an overlay
// WebView. Scales the page's <audio>/<video> volume and Web Audio output by one gain `g` that the
// app sends through the `swOverlaySound` message listener. Silent (g = 0) until the app answers.
// Stream tap (SWIRL-363): while the app sends "tap:1", the page's Web Audio is taken before `g` and
// posted to the app as PCM (format at `send`); media elements are routed into Web Audio for it.
// Each part is in its own try: this script must never break the page.
// Tests: scripts/dev/overlay-sound/overlay_gain.test.mjs (node --test).
(function () {
  if (typeof WeakRef !== 'function') return;
  var g = 0;
  var refs = []; // WeakRefs of the media elements seen, to re-apply a new gain
  var pruneAt = 64;
  var setters = []; // run on every gain change
  var tap = false; // the app wants the stream tap
  var sources = new WeakMap(); // element -> the source node the tap routed it through
  var ours = new WeakSet(); // those source nodes
  var onPlay = function () {}; // the tap's hook, set below

  function clamp(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

  function each(list, fn) {
    var kept = [];
    for (var i = 0; i < list.length; i++) {
      var x = list[i].deref();
      if (x) { fn(x); kept.push(list[i]); }
    }
    return kept;
  }

  // Replaces the constructor window[name] with one that calls after(object, args); prototype,
  // name and instanceof stay as they were.
  // pick(args) may return an existing object to give back instead of constructing one.
  function wrapCtor(name, after, pick) {
    var Native = window[name];
    if (typeof Native !== 'function') return;
    var W = function () {
      if (!new.target) return Native.apply(this, arguments);
      var o = null;
      try { o = pick && pick(arguments); } catch (e) {}
      if (o) return o;
      o = Reflect.construct(Native, arguments, new.target || Native);
      try { after(o, arguments); } catch (e) {}
      return o;
    };
    Object.defineProperty(W, 'name', { value: name });
    W.prototype = Native.prototype;
    window[name] = W;
  }

  try {
    var proto = HTMLMediaElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'volume');
    var getV = desc.get, setV = desc.set;
    var wanted = new WeakMap(); // element -> the volume the page asked for
    // Elements played through Web Audio: the context's gain scales them, so they keep their own volume.
    var routed = new WeakSet();

    // Each gain change fires volumechange on tracked elements while el.volume reads unchanged; left as is.
    var apply = function (el) { setV.call(el, routed.has(el) ? wanted.get(el) : clamp(wanted.get(el) * g)); };
    var track = function (el) {
      if (!(el instanceof HTMLMediaElement) || wanted.has(el)) return;
      wanted.set(el, getV.call(el));
      refs.push(new WeakRef(el));
      if (refs.length >= pruneAt) { refs = each(refs, function () {}); pruneAt = Math.max(64, refs.length * 2); }
      apply(el);
    };
    var tryTrack = function (el) { try { track(el); } catch (e) {} };
    var route = function (el) {
      if (!(el instanceof HTMLMediaElement)) return;
      routed.add(el);
      track(el);
      apply(el);
    };

    Object.defineProperty(proto, 'volume', {
      configurable: true,
      enumerable: desc.enumerable,
      get: function () { return wanted.has(this) ? wanted.get(this) : getV.call(this); },
      set: function (v) {
        var n = Number(v);
        // Out of range: the native setter throws the page's expected error.
        if (!(n >= 0 && n <= 1)) return setV.call(this, v);
        track(this);
        wanted.set(this, n);
        apply(this);
      },
    });

    // Detached elements: new Audio(url), document.createElement, a src set from script, or play().
    // Attached ones (autoplay) through capture listeners on window and on each shadow root (media
    // events do not cross a shadow boundary), before they make sound.
    // shortcut: declarative shadow DOM, innerHTML into a detached container and createElementNS miss these hooks; upgrade if an overlay plays sound that way.
    wrapCtor('Audio', tryTrack);
    var create = Document.prototype.createElement;
    Document.prototype.createElement = function () {
      var el = create.apply(this, arguments);
      tryTrack(el);
      return el;
    };
    var src = Object.getOwnPropertyDescriptor(proto, 'src');
    Object.defineProperty(proto, 'src', {
      configurable: true,
      enumerable: src.enumerable,
      get: src.get,
      set: function (v) { tryTrack(this); src.set.call(this, v); },
    });
    var play = proto.play;
    proto.play = function () {
      tryTrack(this);
      try { onPlay(this); } catch (e) {}
      return play.apply(this, arguments);
    };
    var onEvent = function (e) {
      tryTrack(e.target);
      if (e.type !== 'loadstart') try { onPlay(e.target); } catch (err) {}
    };
    var listen = function (target) {
      ['loadstart', 'play', 'playing'].forEach(function (t) { target.addEventListener(t, onEvent, true); });
    };
    listen(window);
    var attach = Element.prototype.attachShadow;
    if (attach) {
      Element.prototype.attachShadow = function () {
        var root = attach.apply(this, arguments);
        try { listen(root); } catch (e) {}
        return root;
      };
    }

    // An element routed into Web Audio still applies its own volume (Web Audio spec): scale it once, by the context's gain.
    var ctxProto = [window.AudioContext, window.BaseAudioContext]
      .map(function (C) { return C && C.prototype; })
      .filter(function (p) { return p && Object.prototype.hasOwnProperty.call(p, 'createMediaElementSource'); })[0];
    if (ctxProto) {
      var createSource = ctxProto.createMediaElementSource;
      // An element the tap routed already has its node; a second one would throw.
      // shortcut: the page gets our node even from its own context, and its connects and disconnects on it are ignored (no page effects, no stop); upgrade if an overlay needs its own graph on such an element.
      ctxProto.createMediaElementSource = function (el) {
        var mine = sources.get(el);
        if (mine) return mine;
        var n = createSource.apply(this, arguments);
        try { route(el); } catch (e) {}
        return n;
      };
    }
    wrapCtor('MediaElementAudioSourceNode', function (n, args) { if (args[1]) route(args[1].mediaElement); },
      function (args) { return args[1] && sources.get(args[1].mediaElement); });

    setters.push(function () { refs = each(refs, apply); });
  } catch (e) {}

  try {
    var Ctx = window.AudioContext;
    var Dest = window.AudioDestinationNode;
    var node = AudioNode.prototype;
    var connect = node.connect, disconnect = node.disconnect;
    // AudioContext -> its nodes: page nodes -> pre (unity) -> local (gain g) -> destination, and while
    // the tap is on pre -> proc (the tap) -> mute (gain 0) -> destination: the stream gets the full signal.
    var graphs = new WeakMap();
    var contexts = [];

    // Only a live AudioContext's speakers: an OfflineAudioContext renders to a buffer.
    var graphFor = function (ctx) {
      if (!(ctx instanceof Ctx)) return null;
      var s = graphs.get(ctx);
      if (!s) {
        s = { pre: ctx.createGain(), local: ctx.createGain(), proc: null, mute: null };
        s.local.gain.value = g;
        connect.call(s.pre, s.local);
        connect.call(s.local, ctx.destination);
        graphs.set(ctx, s);
        contexts.push(new WeakRef(ctx));
        if (tap) try { tapContext(ctx, s); } catch (e) {}
      }
      return s;
    };
    var preFor = function (dest) {
      var s = dest instanceof Dest ? graphFor(dest.context) : null;
      return s ? s.pre : null;
    };

    node.connect = function (dest) {
      if (ours.has(this)) return dest;
      var n = null;
      try { n = preFor(dest); } catch (e) {}
      if (!n) return connect.apply(this, arguments);
      var args = Array.prototype.slice.call(arguments);
      args[0] = n;
      connect.apply(this, args);
      return dest;
    };
    node.disconnect = function (dest) {
      if (ours.has(this)) return;
      var s = dest instanceof Dest ? graphs.get(dest.context) : null;
      if (!s) return disconnect.apply(this, arguments);
      var args = Array.prototype.slice.call(arguments);
      args[0] = s.pre;
      return disconnect.apply(this, args);
    };

    setters.push(function () {
      contexts = each(contexts, function (ctx) {
        // A short ramp: a dragged slider does not click.
        graphs.get(ctx).local.gain.setTargetAtTime(g, ctx.currentTime, 0.02);
      });
    });
  } catch (e) {}

  // The stream tap. Off: the processor is disconnected, so it does no work.
  try {
    var own = null; // this script's AudioContext for media elements outside Web Audio
    var broken = false; // the bridge refused an ArrayBuffer: no tap in this frame
    var nextSend = 0;
    var ids = [null, null, null, null]; // stream id slots of the tapped contexts; a closed context frees its slot

    // Little-endian: [0] version 1, [1] channels (1|2), [2] stream id (0..3), [3] 0, [4..7] sample rate (uint32), then
    // Int16 PCM interleaved, at most 4096 frames. Silent blocks are not sent.
    var send = function (ctx, id, buf) {
      if (!tap) return;
      // The processor's input is 2 channels (explicit count): the node itself downmixes more.
      var ch = buf.numberOfChannels > 1 ? 2 : 1;
      var n = Math.min(buf.length, 4096);
      var data = [buf.getChannelData(0), buf.getChannelData(ch - 1)];
      var peak = 0, c, i;
      for (c = 0; c < ch; c++) for (i = 0; i < n; i++) { var a = Math.abs(data[c][i]); if (a > peak) peak = a; }
      if (!(peak >= 1e-4)) return;
      // At most one message per 5 ms on average (4 contexts at 48 kHz need ~94/s), bursts of 20.
      var now = Date.now();
      if (nextSend > now + 100) return;
      nextSend = Math.max(nextSend, now) + 5;
      var out = new DataView(new ArrayBuffer(8 + n * ch * 2));
      out.setUint8(0, 1);
      out.setUint8(1, ch);
      out.setUint8(2, id);
      out.setUint32(4, ctx.sampleRate, true);
      for (i = 0; i < n; i++) for (c = 0; c < ch; c++) {
        var v = Math.round(data[c][i] * 32768);
        out.setInt16(8 + (i * ch + c) * 2, v > 32767 ? 32767 : v < -32768 ? -32768 : v, true);
      }
      try { bridge.postMessage(out.buffer); } catch (e) { broken = true; setTap(false); }
    };

    var tapContext = function (ctx, s) {
      if (ctx.state === 'closed') return;
      // shortcut: a 5th open context in a frame is not tapped (stream ids 0..3); upgrade if an overlay needs more.
      var id = ids.indexOf(null);
      if (tap && !s.proc && id >= 0) {
        // Blocks of at most ~43 ms, under the app's 50 ms sync delay: a longer block underruns, every block.
        var size = ctx.sampleRate <= 12000 ? 256 : ctx.sampleRate <= 24000 ? 512 : 2048;
        s.proc = ctx.createScriptProcessor(size, 2, 2);
        var slot = ids[id] = {};
        ctx.addEventListener('statechange', function () { if (ctx.state === 'closed' && ids[id] === slot) ids[id] = null; });
        // A callback queued before close must not send on an id a newer context took.
        s.proc.onaudioprocess = function (e) { try { if (ids[id] === slot) send(ctx, id, e.inputBuffer); } catch (err) {} };
        s.mute = ctx.createGain();
        s.mute.gain.value = 0;
        connect.call(s.mute, ctx.destination); // a processor runs only while its output is pulled
      }
      if (!s.proc) return;
      if (tap) { connect.call(s.pre, s.proc); connect.call(s.proc, s.mute); }
      else { disconnect.call(s.pre, s.proc); disconnect.call(s.proc); }
    };

    // A cross-origin file without CORS goes silent in Web Audio: it keeps its own output. Unknown
    // source (not loaded yet): wait for its play/playing event.
    var tainted = function (el) {
      var u = el.currentSrc || el.src;
      if (!u) return true;
      return !el.crossOrigin && !/^(data|blob):/.test(u) && new URL(u, location.href).origin !== location.origin;
    };
    var wake = function () { if (own && own.state === 'suspended') own.resume().catch(function () {}); };
    // Once routed, an element stays routed (Web Audio cannot undo it); its local volume is then the context gain.
    var routeEl = function (el) {
      if (!tap || !(el instanceof HTMLMediaElement) || routed.has(el) || tainted(el)) return;
      own = own || new Ctx();
      var n = createSource.call(own, el);
      ours.add(n);
      sources.set(el, n);
      route(el);
      connect.call(n, graphFor(own).pre);
    };
    onPlay = function (el) { routeEl(el); wake(); };
    window.addEventListener('pointerdown', wake, true);

    var setTap = function (on) {
      on = on && !broken;
      if (on === tap) return;
      tap = on;
      contexts = each(contexts, function (ctx) { try { tapContext(ctx, graphs.get(ctx)); } catch (e) {} });
      if (tap) refs = each(refs, function (el) { try { if (!el.paused) onPlay(el); } catch (e) {} });
    };
  } catch (e) {}

  try {
    // Kept here: a page that overwrites the global later cannot take it away.
    var bridge = window.swOverlaySound;
    if (!bridge) return;
    bridge.addEventListener('message', function (e) {
      if (e.data === 'tap:1' || e.data === 'tap:0') {
        try { setTap(e.data === 'tap:1'); } catch (err) {}
        return;
      }
      var v = Number(e.data);
      if (!(v >= 0 && v <= 1) || v === g) return;
      g = v;
      setters.forEach(function (f) { try { f(); } catch (err) {} });
      // Still here: keeps this frame the newest for the app's frame cap. The answer carries the same gain and is ignored.
      bridge.postMessage('hello');
    });
    bridge.postMessage('hello');
    // 'bye' lets the app drop this frame; a page back from the back/forward cache says hello again.
    window.addEventListener('pagehide', function () { try { bridge.postMessage('bye'); } catch (e) {} });
    window.addEventListener('pageshow', function (e) { try { if (e.persisted) bridge.postMessage('hello'); } catch (err) {} });
  } catch (e) {}
})();
