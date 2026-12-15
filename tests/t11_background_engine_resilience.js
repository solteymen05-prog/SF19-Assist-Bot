// v2.11.0: background creation race / retry, and engine that never boots.
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const { check, summary, sleep, PROJ } = require('./harness');

(async () => {
  // ---------- background: hasDocument() true while the document is still loading
  {
    const connectListeners = [];
    const delivered = [];
    let loaded = false, creating = false, creates = 0; const installed = [];
    const chrome = {
      offscreen: {
        Reason: { WORKERS: 'WORKERS' },
        // Real Chrome can report the document as existing before its script ran.
        hasDocument: async () => creating,
        createDocument: async () => { creates++; creating = true; await sleep(60); loaded = true; },
      },
      runtime: {
        onConnect: { addListener: (fn) => connectListeners.push(fn) },
        onMessage: { addListener() {} }, onStartup: { addListener() {} }, onInstalled: { addListener: (fn) => installed.push(fn) },
        sendMessage: async (msg) => { if (!loaded) throw new Error('Receiving end does not exist.'); delivered.push(msg); },
      },
    };
    const sb = { chrome, console, Date, Math, Promise, Map, setTimeout, clearTimeout };
    vm.createContext(sb);
    vm.runInContext(fs.readFileSync(path.join(PROJ, 'background.js'), 'utf8'), sb);
    const mh = []; const dh = [];
    const port = { name: 'sf19', onMessage: { addListener: (f) => mh.push(f) }, onDisconnect: { addListener: (f) => dh.push(f) }, postMessage() {} };
    // two overlapping callers: connecting the port starts the creation (the
    // document is created lazily, no longer on install), then the first port
    // message arrives while the document is still loading
    connectListeners[0](port);
    await sleep(5);
    mh[0]({ type: 'analyze', id: 1, fen: 'x' });
    await sleep(400);
    check('B1 message sent during offscreen load is delivered (not lost to the race)', delivered.some((m) => m.type === 'analyze'), delivered);
    check('B2 document is still created only once', creates === 1, creates);
  }
  {
    // transient "receiving end does not exist" -> retried
    const connectListeners = []; const delivered = [];
    let attempts = 0;
    const chrome = {
      offscreen: { Reason: { WORKERS: 'WORKERS' }, hasDocument: async () => true, createDocument: async () => {} },
      runtime: {
        onConnect: { addListener: (fn) => connectListeners.push(fn) },
        onMessage: { addListener() {} }, onStartup: { addListener() {} }, onInstalled: { addListener() {} },
        sendMessage: async (msg) => { attempts++; if (attempts < 3) throw new Error('Receiving end does not exist.'); delivered.push(msg); },
      },
    };
    const sb = { chrome, console, Date, Math, Promise, Map, setTimeout, clearTimeout };
    vm.createContext(sb);
    vm.runInContext(fs.readFileSync(path.join(PROJ, 'background.js'), 'utf8'), sb);
    const mh = []; const posted = [];
    const port = { name: 'sf19', onMessage: { addListener: (f) => mh.push(f) }, onDisconnect: { addListener() {} }, postMessage: (m) => posted.push(m) };
    connectListeners[0](port);
    mh[0]({ type: 'analyze', id: 2, fen: 'y' });
    await sleep(1200);
    check('B3 a transient delivery failure is retried and succeeds', delivered.length === 1 && delivered[0].id === 2, { attempts, delivered });
    check('B3b the user is not shown an error for a recovered failure', !posted.some((m) => m.type === 'error'), posted);
  }

  // ---------- offscreen: engine that never boots must not hang requests forever
  {
    const SCALE = 200; // run the 1.5 s... 30 s timers 200x faster
    const timers = (fn, ms, ...a) => setTimeout(fn, Math.max(1, Math.round((ms || 0) / SCALE)), ...a);
    const handlers = []; const replies = []; let workers = 0;
    class DeadWorker {
      constructor() { workers++; setTimeout(() => this.onerror && this.onerror(new Error('boom')), 1); }
      postMessage() {} terminate() {}
    }
    const sb = {
      console, setTimeout: timers, clearTimeout, Date, Math, JSON, Promise,
      chrome: { runtime: { getURL: (p) => p, sendMessage: (m) => { if (m.target === 'background') replies.push(m); return Promise.resolve(); }, onMessage: { addListener: (h) => handlers.push(h) } } },
      Worker: DeadWorker,
    };
    sb.self = sb; vm.createContext(sb);
    vm.runInContext(fs.readFileSync(path.join(PROJ, 'chesslib.js'), 'utf8'), sb);
    vm.runInContext(fs.readFileSync(path.join(PROJ, 'offscreen.js'), 'utf8'), sb);
    const send = (m) => handlers.forEach((h) => h(Object.assign({ target: 'offscreen' }, m)));
    await sleep(400); // all restarts burn through
    const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    send({ type: 'analyze', id: 1, fen: START, sourcePortId: 'p1' });
    await sleep(30);
    const err = replies.find((r) => r.type === 'error' && r.id === 1);
    check('E1 once restarts are exhausted a new request gets an error instead of waiting forever', !!err, replies.slice(-3));
    const before = workers;
    await sleep(600); // revive timer (30 s / 200 = 150 ms)
    check('E2 the engine is given a fresh chance after the cool-down', workers > before, { before, after: workers });
  }

  const failed = summary();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
