// Regressions for the post-2.11.0 fixes (items 1-4 of the review). One section per issue.
//   Item 1: cache results must not answer requests that need a higher analysis quality
//   Item 2: routing fields cannot be overridden by content; sender validation
//   Item 3: offscreen/engine document is created lazily and closed when idle
//   Item 4: a dead port (postMessage throws) must not break content.js; link is re-established
const path = require('path');
const vm = require('vm');
const fs = require('fs');
const { createOffscreen, sleep, waitFor, check, summary, PROJ } = require('./harness');
const { createStack } = require('./fullstack');

const OPP = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const OTHER = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
const isBest = (id) => (r) => r.type === 'best' && r.id === id;

async function item1() {
  // A1: a 30 ms Auto Play result must not answer a normal (high quality) request
  {
    const o = createOffscreen();
    await waitFor(() => o.log.cmds.includes('isready'));
    o.send({ type: 'analyze', id: 1, fen: OTHER, autoPlay: true, sourcePortId: 'p1' });
    await waitFor(() => o.replies.some(isBest(1)));
    o.send({ type: 'analyze', id: 2, fen: OTHER, autoPlay: false, sourcePortId: 'p1' });
    await waitFor(() => o.replies.some(isBest(2)));
    const r2 = o.replies.find(isBest(2));
    const last = o.log.searches[o.log.searches.length - 1];
    check('1.A1 30 ms Auto Play result is NOT served to a normal request', r2 && r2.cached !== true, r2);
    check('1.A2 normal request triggers a fresh 6500 ms search', o.log.searches.length === 2 && last.mt === 6500, o.log.searches);
    // and the better result replaces the shallow cache entry
    const n = o.log.searches.length;
    o.send({ type: 'analyze', id: 3, fen: OTHER, autoPlay: false, sourcePortId: 'p1' });
    await waitFor(() => o.replies.some(isBest(3)));
    const r3 = o.replies.find(isBest(3));
    check('1.A3 the fresh high-quality result is then reused (cached, no new search)', r3 && r3.cached === true && o.log.searches.length === n, r3);
    check('1.A4 no go-while-searching violations', o.log.violations.length === 0, o.log.violations);
  }
  // B: the reverse direction stays instant (a good result satisfies a fast request)
  {
    const o = createOffscreen();
    await waitFor(() => o.log.cmds.includes('isready'));
    o.send({ type: 'analyze', id: 1, fen: OTHER, autoPlay: false, sourcePortId: 'p1' });
    await waitFor(() => o.replies.some(isBest(1)));
    const n = o.log.searches.length;
    o.send({ type: 'analyze', id: 2, fen: OTHER, autoPlay: true, sourcePortId: 'p1' });
    await waitFor(() => o.replies.some(isBest(2)), 500);
    const r2 = o.replies.find(isBest(2));
    check('1.B1 a 6500 ms result still answers an Auto Play request instantly', r2 && r2.cached === true && o.log.searches.length === n, r2);
  }
  // C: ponder results keep their designed role, but only at matching quality
  {
    // C-normal: normal ponder (3200 ms) still answers normal requests instantly
    const o = createOffscreen();
    await waitFor(() => o.log.cmds.includes('isready'));
    o.send({ type: 'ponder', id: 5, fen: OPP, autoPlay: false, sourcePortId: 'p1' });
    await waitFor(() => o.replies.some((r) => r.type === 'ponder-status' && r.done === r.total && r.total > 0), 4000);
    const kids = o.log.searches.slice(1).map((s) => ({ fen: s.fen, positionCmd: s.positionCmd }));
    const before = o.log.searches.length;
    kids.forEach((k, i) => o.send({ type: 'analyze', id: 10 + i, fen: k.fen, positionCmd: k.positionCmd, autoPlay: false, sourcePortId: 'p1' }));
    await sleep(40);
    const allInstant = kids.every((k, i) => { const r = o.replies.find(isBest(10 + i)); return r && r.cached === true && r.source === 'ponder'; });
    check('1.C1 normal-mode ponder still answers normal requests instantly (feature preserved)', kids.length > 0 && allInstant && o.log.searches.length === before, o.replies.filter((r) => r.type === 'best'));
  }
  {
    // C-auto: 75 ms Auto Play ponder results answer Auto Play requests but NOT normal ones
    const o = createOffscreen();
    await waitFor(() => o.log.cmds.includes('isready'));
    o.send({ type: 'ponder', id: 5, fen: OPP, autoPlay: true, sourcePortId: 'p1' });
    await waitFor(() => o.replies.some((r) => r.type === 'ponder-status' && r.done === r.total && r.total > 0), 4000);
    const kids = o.log.searches.slice(1).map((s) => ({ fen: s.fen, positionCmd: s.positionCmd }));
    const before = o.log.searches.length;
    o.send({ type: 'analyze', id: 20, fen: kids[0].fen, positionCmd: kids[0].positionCmd, autoPlay: true, sourcePortId: 'p1' });
    await sleep(30);
    const ra = o.replies.find(isBest(20));
    check('1.C2 Auto Play ponder result answers an Auto Play request instantly', ra && ra.cached === true && ra.source === 'ponder' && o.log.searches.length === before, ra);
    o.send({ type: 'analyze', id: 21, fen: kids[1].fen, positionCmd: kids[1].positionCmd, autoPlay: false, sourcePortId: 'p1' });
    await waitFor(() => o.replies.some(isBest(21)));
    const rn = o.replies.find(isBest(21));
    const last = o.log.searches[o.log.searches.length - 1];
    check('1.C3 Auto Play ponder result does NOT answer a normal request', rn && rn.cached !== true, rn);
    check('1.C4 normal request ran a fresh 6500 ms search on that child', last.fen === kids[1].fen && last.mt === 6500, last);
  }
  {
    // D: an in-flight 75 ms Auto Play ponder search must not be "promoted" to answer a normal request
    const o = createOffscreen({ speed: 3 }); // fake search takes movetime/3 ms
    await waitFor(() => o.log.cmds.includes('isready'));
    o.send({ type: 'ponder', id: 5, fen: OPP, autoPlay: true, sourcePortId: 'p1' });
    await waitFor(() => o.log.searches.length >= 2, 4000); // first child search is running
    const child = o.log.searches[1];
    o.send({ type: 'analyze', id: 30, fen: child.fen, positionCmd: child.positionCmd, autoPlay: false, sourcePortId: 'p1' });
    await waitFor(() => o.log.searches.some((s) => s.mt === 6500 && s.fen === child.fen), 3000);
    check('1.D1 in-flight Auto Play ponder is not promoted to a normal request (fresh 6500 ms search started)',
      o.log.searches.some((s) => s.mt === 6500 && s.fen === child.fen), o.log.searches.map((s) => [s.mt, s.fen.slice(0, 20)]));
    check('1.D2 no go-while-searching violations', o.log.violations.length === 0, o.log.violations);
  }
  {
    // E: switching Auto Play OFF makes ponder re-analyse children that only have a shallow entry
    const o = createOffscreen();
    await waitFor(() => o.log.cmds.includes('isready'));
    o.send({ type: 'ponder', id: 5, fen: OPP, autoPlay: true, sourcePortId: 'p1' });
    await waitFor(() => o.replies.some((r) => r.id === 5 && r.type === 'ponder-status' && r.done === r.total && r.total > 0), 4000);
    const n = o.log.searches.length;
    o.send({ type: 'ponder', id: 6, fen: OPP, autoPlay: false, sourcePortId: 'p1' });
    await waitFor(() => o.replies.some((r) => r.id === 6 && r.type === 'ponder-status' && r.done === r.total && r.total > 0), 4000);
    const normalChildren = o.log.searches.slice(n).filter((s) => s.mt === 3200);
    check('1.E1 normal ponder re-analyses children that only have shallow Auto Play entries', normalChildren.length === 5, o.log.searches.slice(n).map((s) => s.mt));
    const m = o.log.searches.length;
    o.send({ type: 'ponder', id: 7, fen: OPP, autoPlay: true, sourcePortId: 'p1' });
    await waitFor(() => o.replies.some((r) => r.id === 7 && r.type === 'ponder-status' && r.done === r.total && r.total > 0), 4000);
    const extraChildren = o.log.searches.slice(m).filter((s) => s.mt === 75).length;
    check('1.E2 Auto Play ponder does not redo children that already have better entries', extraChildren === 0, o.log.searches.slice(m).map((s) => s.mt));
  }
}

// Build the real background.js in a sandbox with a controllable chrome mock.
function makeBackground(extra = {}, opts = {}) {
  const runtimeListeners = []; const connectListeners = []; const sent = [];
  let offscreenExists = !!opts.docExists; let creates = 0; let closes = 0;
  // Long timers (>= 1 s: the idle-close grace period) are captured so a test can
  // fire them on demand instead of waiting 20 s; short retry timers run for real.
  const timers = [];
  const fakeSetTimeout = (fn, ms, ...a) => {
    if (ms >= 1000) { const t = { fn, ms, cleared: false }; timers.push(t); return t; }
    return setTimeout(fn, ms, ...a);
  };
  const fakeClearTimeout = (t) => { if (t && typeof t === 'object' && 'cleared' in t) t.cleared = true; else clearTimeout(t); };
  const chrome = {
    offscreen: {
      Reason: { WORKERS: 'WORKERS' },
      hasDocument: async () => offscreenExists,
      createDocument: async () => { creates++; if (opts.slowCreate) await sleep(opts.slowCreate); offscreenExists = true; },
      closeDocument: async () => { closes++; if (opts.slowClose) await sleep(opts.slowClose); offscreenExists = false; },
    },
    runtime: {
      id: 'sf19-ext',
      onConnect: { addListener: (fn) => connectListeners.push(fn) },
      onMessage: { addListener: (fn) => runtimeListeners.push(fn) },
      onStartup: { addListener() {} }, onInstalled: { addListener() {} },
      sendMessage: async (msg) => { sent.push(msg); },
    },
    ...extra,
  };
  const sb = { chrome, console, Date, Math, Promise, Map, Set, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout };
  vm.createContext(sb);
  vm.runInContext(fs.readFileSync(path.join(PROJ, 'background.js'), 'utf8'), sb);
  const pendingTimers = () => timers.filter((t) => !t.cleared);
  const fireTimers = async () => { for (const t of pendingTimers()) { t.cleared = true; t.fn(); } await sleep(30); };
  const connect = (portExtra = {}) => {
    const mh = []; const dh = []; const posted = [];
    const port = { name: 'sf19', onMessage: { addListener: (f) => mh.push(f) }, onDisconnect: { addListener: (f) => dh.push(f) }, postMessage: (m) => posted.push(m), ...portExtra };
    connectListeners.forEach((f) => f(port));
    return { port, mh, dh, posted };
  };
  return { sb, chrome, sent, runtimeListeners, connectListeners, connect, exists: () => offscreenExists, creates: () => creates, closes: () => closes, pendingTimers, fireTimers };
}

async function item2() {
  // ---- background: content can no longer override the routing fields
  {
    const bg = makeBackground();
    const c = bg.connect();
    c.mh[0]({ type: 'analyze', id: 1, fen: 'x', target: 'background', sourcePortId: 'forged' });
    await sleep(60);
    check('2.A1 forged `target` from content cannot redirect the message', bg.sent.length === 1 && bg.sent[0].target === 'offscreen', bg.sent);
    check('2.A2 forged sourcePortId is replaced by the real port id', bg.sent[0] && bg.sent[0].sourcePortId !== 'forged' && !!bg.sent[0].sourcePortId, bg.sent);
    check('2.A3 payload fields are still forwarded', bg.sent[0] && bg.sent[0].fen === 'x' && bg.sent[0].id === 1, bg.sent);
  }
  // ---- background: only engine request types are accepted from content
  {
    const bg = makeBackground();
    const c = bg.connect();
    c.mh[0]({ type: 'port-closed', sourcePortId: 'someone-else' });
    c.mh[0]({ type: 'something-else' });
    c.mh[0](null); c.mh[0]('str'); c.mh[0]({});
    c.mh[0]({ type: 'stop' }); c.mh[0]({ type: 'stop-all' }); c.mh[0]({ type: 'ponder', id: 2, fen: 'y' });
    await sleep(80);
    const types = bg.sent.map((m) => m.type);
    check('2.B1 content cannot send port-closed / unknown / malformed messages', JSON.stringify(types) === JSON.stringify(['stop', 'stop-all', 'ponder']), types);
  }
  // ---- background: replies are accepted only from internal senders
  {
    const bg = makeBackground();
    const c = bg.connect();
    c.mh[0]({ type: 'analyze', id: 1, fen: 'x' });
    await sleep(40);
    const pid = bg.sent[0].sourcePortId;
    const reply = (sender) => bg.runtimeListeners.forEach((h) => h({ target: 'background', sourcePortId: pid, type: 'best', id: 1, move: 'e2e4' }, sender));
    reply({ id: 'sf19-ext', tab: { id: 5 }, url: 'https://www.chess.com/play' });
    check('2.C1 reply forged by a content script (sender.tab) is dropped', c.posted.length === 0, c.posted);
    reply({ id: 'other-extension' });
    check('2.C2 reply from another extension is dropped', c.posted.length === 0, c.posted);
    reply({ id: 'sf19-ext', url: 'chrome-extension://sf19-ext/offscreen.html' });
    check('2.C3 reply from the extension\'s own page is delivered', c.posted.length === 1 && c.posted[0].move === 'e2e4' && c.posted[0].target === undefined && c.posted[0].sourcePortId === undefined, c.posted);
    reply(undefined);
    check('2.C4 (test-double compatibility) a missing sender is tolerated', c.posted.length === 2, c.posted.length);
  }
  // ---- background: a port from another extension id is refused
  {
    const bg = makeBackground();
    const c = bg.connect({ sender: { id: 'evil-extension' } });
    c.mh[0] && c.mh[0]({ type: 'analyze', id: 1, fen: 'x' });
    await sleep(40);
    check('2.D1 port with a foreign sender id is ignored', c.mh.length === 0 && bg.sent.length === 0, { handlers: c.mh.length, sent: bg.sent });
    const own = bg.connect({ sender: { id: 'sf19-ext', tab: { id: 1 }, url: 'https://lichess.org/abcd1234' } });
    own.mh[0]({ type: 'analyze', id: 2, fen: 'z' });
    await sleep(40);
    check('2.D2 the extension\'s own content-script port works normally', bg.sent.some((m) => m.id === 2), bg.sent);
  }
  // ---- offscreen: messages from a content script / foreign extension cannot drive the engine
  {
    const o = createOffscreen();
    await waitFor(() => o.log.cmds.includes('isready'));
    o.sandbox.chrome.runtime.id = 'sf19-ext';
    o.send({ type: 'analyze', id: 1, fen: OTHER, sourcePortId: 'victim' }, { id: 'sf19-ext', tab: { id: 9 } });
    o.send({ type: 'analyze', id: 2, fen: OTHER, sourcePortId: 'victim' }, { id: 'other-extension' });
    await sleep(120);
    check('2.E1 offscreen ignores engine requests sent by a content script or foreign extension', o.log.searches.length === 0 && o.replies.length === 0, { s: o.log.searches.length, r: o.replies });
    o.send({ type: 'analyze', id: 3, fen: OTHER, sourcePortId: 'p1' }, { id: 'sf19-ext', url: 'chrome-extension://sf19-ext/background.js' });
    await waitFor(() => o.replies.some(isBest(3)));
    check('2.E2 requests from the service worker are processed as before', o.replies.some(isBest(3)), o.replies);
    o.send({ type: 'analyze', id: 4, fen: OTHER, sourcePortId: 'p1' });
    await waitFor(() => o.replies.some(isBest(4)), 500);
    check('2.E3 (test-double compatibility) missing sender is tolerated', o.replies.some(isBest(4)), o.replies);
  }
}

async function item3() {
  // 3.A: nothing is created at install / browser start
  {
    const started = []; const installed = [];
    const bg = makeBackground({}, {});
    // fire whatever startup hooks the worker registered (none expected)
    bg.chrome.runtime.onStartup.addListener = (f) => started.push(f);
    await sleep(60);
    check('3.A1 loading the service worker does not create the engine document', bg.creates() === 0 && !bg.exists(), bg.creates());
    // re-load with spies on the registration functions
    const regs = { startup: 0, installed: 0 };
    const spy = makeBackground({}, {});
    const src = fs.readFileSync(path.join(PROJ, 'background.js'), 'utf8');
    check('3.A2 no eager onStartup/onInstalled creation hooks remain', !/onStartup\.addListener/.test(src) && !/onInstalled\.addListener/.test(src), 'hooks still present');
  }
  // 3.B: first tab creates (once), engine is pre-warmed
  {
    const bg = makeBackground({}, { slowCreate: 30 });
    const a = bg.connect();
    const b = bg.connect();
    await sleep(100);
    check('3.B1 connecting a chess tab creates the document (pre-warm, no message needed)', bg.exists() && bg.creates() === 1, { creates: bg.creates() });
    check('3.B2 a second tab reuses the same document', bg.creates() === 1, bg.creates());
    check('3.B3 no idle-close timer while tabs are connected', bg.pendingTimers().length === 0, bg.pendingTimers().length);
    // two tabs: closing one must not schedule a close
    a.dh[0]();
    await sleep(30);
    check('3.B4 closing one of two tabs does not schedule an idle close', bg.pendingTimers().length === 0, bg.pendingTimers().length);
    // last tab closes
    b.dh[0]();
    await sleep(30);
    check('3.B5 closing the last tab schedules an idle close (not an immediate one)', bg.pendingTimers().length === 1 && bg.closes() === 0 && bg.exists(), { timers: bg.pendingTimers().length, closes: bg.closes() });
    check('3.B6 grace period is 20 s (shorter than the ~30 s service-worker idle limit)', bg.pendingTimers()[0].ms === 20000, bg.pendingTimers()[0] && bg.pendingTimers()[0].ms);
    await bg.fireTimers();
    check('3.B7 after the grace period the document is closed', bg.closes() === 1 && !bg.exists(), { closes: bg.closes() });
  }
  // 3.C: reconnecting inside the grace period keeps the engine
  {
    const bg = makeBackground({}, {});
    const a = bg.connect(); await sleep(30);
    a.dh[0](); await sleep(20);
    check('3.C1 idle timer is pending after the tab went away', bg.pendingTimers().length === 1, bg.pendingTimers().length);
    const b = bg.connect(); await sleep(30);
    check('3.C2 reconnecting cancels the idle close', bg.pendingTimers().length === 0, bg.pendingTimers().length);
    await bg.fireTimers();
    check('3.C3 the document survives and is not recreated', bg.exists() && bg.closes() === 0 && bg.creates() === 1, { closes: bg.closes(), creates: bg.creates() });
  }
  // 3.D: a tab that connects while the close timer callback is already running is protected
  {
    const bg = makeBackground({}, {});
    const a = bg.connect(); await sleep(30);
    a.dh[0](); await sleep(20);
    const t = bg.pendingTimers()[0]; t.cleared = true; t.fn();   // timer callback starts (awaits hasDocument)
    bg.connect();                                                  // tab connects right now
    await sleep(60);
    check('3.D1 a tab connecting during the close check keeps the engine alive', bg.exists() && bg.closes() === 0, { closes: bg.closes() });
  }
  // 3.E: closing is in flight when a tab connects -> wait, then recreate exactly once
  {
    const bg = makeBackground({}, { slowClose: 60 });
    const a = bg.connect(); await sleep(30);
    a.dh[0](); await sleep(20);
    const t = bg.pendingTimers()[0]; t.cleared = true; t.fn();
    await sleep(15);                       // closeDocument() is now in flight
    const c = bg.connect();
    c.mh[0]({ type: 'analyze', id: 1, fen: 'x' });
    await sleep(250);
    check('3.E1 connect during an in-flight close ends with a live document', bg.exists(), { exists: bg.exists(), creates: bg.creates(), closes: bg.closes() });
    check('3.E2 it was closed once and created once more (no double-create)', bg.closes() === 1 && bg.creates() === 2, { closes: bg.closes(), creates: bg.creates() });
    check('3.E3 the queued analyze request was delivered to the new document', bg.sent.some((m) => m.type === 'analyze' && m.id === 1), bg.sent);
  }
  // 3.F: late port-closed cleanup must not resurrect a closed engine
  {
    // direct proof: with no document present, a disconnect creates nothing and sends nothing
    const bg = makeBackground({}, {});
    const a = bg.connect(); await sleep(30);
    bg.chrome.offscreen.closeDocument();                // document vanishes behind our back
    await sleep(10);
    const createsBefore = bg.creates(); const sentBefore = bg.sent.length;
    a.dh[0](); await sleep(60);
    check('3.F2 disconnect with no document present creates nothing and sends nothing', bg.creates() === createsBefore && bg.sent.length === sentBefore, { createsBefore, creates: bg.creates(), sent: bg.sent.slice(sentBefore) });
  }
  // 3.G: port-closed is still delivered, in order, while the document exists (t6 A4 semantics)
  {
    const bg = makeBackground({}, {});
    const a = bg.connect(); await sleep(30);
    a.mh[0]({ type: 'analyze', id: 1, fen: 'x' });
    await sleep(40);   // (a request still queued when the port closes is dropped by design, as before)
    a.dh[0]();
    await sleep(80);
    const types = bg.sent.map((m) => m.type);
    check('3.G1 queued request then port-closed are delivered in order', JSON.stringify(types) === JSON.stringify(['analyze', 'port-closed']), types);
  }
  // 3.H: service-worker restart with a leftover engine and no tab
  {
    const bg = makeBackground({}, { docExists: true });
    check('3.H1 a freshly started worker schedules a check for a leftover engine', bg.pendingTimers().length === 1, bg.pendingTimers().length);
    await bg.fireTimers();
    check('3.H2 nobody reconnected: the leftover engine is closed', bg.closes() === 1 && !bg.exists(), { closes: bg.closes() });
  }
  {
    const bg = makeBackground({}, { docExists: true });
    bg.connect();                                        // tab reconnects after the restart
    await sleep(30);
    await bg.fireTimers();
    check('3.H3 a tab reconnecting after the restart keeps the engine', bg.exists() && bg.closes() === 0, { closes: bg.closes() });
  }
  {
    const bg = makeBackground({}, { docExists: true });
    await bg.fireTimers();                                   // start-up check ran (closed the leftover engine)
    await bg.chrome.offscreen.createDocument();              // ...and an engine appears again with no tab known
    bg.runtimeListeners.forEach((h) => h({ target: 'background', sourcePortId: 'unknown', type: 'info' }, { id: 'sf19-ext' }));
    check('3.H4 a reply addressed to an unknown tab while nobody is connected schedules a close', bg.pendingTimers().length === 1, bg.pendingTimers().length);
    bg.runtimeListeners.forEach((h) => h({ target: 'background', sourcePortId: 'unknown', type: 'info' }, { id: 'sf19-ext' }));
    check('3.H5 repeated stray replies do not keep pushing the deadline back', bg.pendingTimers().length === 1, bg.pendingTimers().length);
  }
}

async function item4() {
  const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const BARNES = 'rnbqkbnr/pppppppp/8/8/8/5P2/PPPPP1PP/RNBQKBNR b KQkq - 0 1';
  const uncaught = [];
  const onUncaught = (e) => uncaught.push(String(e && e.message || e));
  process.on('uncaughtException', onUncaught);
  // Make the CURRENT content-side port behave like Chrome's dead port.
  const kill = (s) => {
    const p = s.ports[s.ports.length - 1];
    p.a.postMessage = () => { throw new Error('Attempting to use a disconnected port object'); };
    return p;
  };
  const fresh = (opts = {}) => createStack({ settings: { color: 'white' }, realEngine: false, engineSpeed: 100, ...opts });
  const wait = async (s) => { await waitFor(() => s.ports.length >= 1, 3000); await sleep(30); };

  // 4.A analyze path
  {
    const s = fresh(); await wait(s);
    kill(s);
    uncaught.length = 0;
    s.setPosition(START, null, { bottomTurn: true });
    await waitFor(() => /BEST/.test(s.status()), 4000);
    check('4.A1 dead port on `analyze`: no uncaught exception', uncaught.length === 0, uncaught);
    check('4.A2 the link is re-established (exactly one new port)', s.ports.length === 2, s.ports.length);
    check('4.A3 the request is re-issued on the new link and answered', /BEST/.test(s.status()), s.status());
    await sleep(600); // the 400 ms reconnect timer must not open a third port
    check('4.A4 no duplicate reconnect after the timer fires', s.ports.length === 2, s.ports.length);
    // a late, real onDisconnect for the already-replaced port must be harmless
    s.ports[0].a.dl.forEach((f) => f());
    await sleep(500);
    check('4.A5 a late onDisconnect of the dead port changes nothing', s.ports.length === 2 && /BEST/.test(s.status()), { ports: s.ports.length, st: s.status() });
    s.cleanup();
  }
  // 4.B ponder path (opponent to move)
  {
    const s = fresh(); await wait(s);
    kill(s);
    uncaught.length = 0;
    s.setPosition('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', 'e2e4', { bottomTurn: false });
    await waitFor(() => /ponder (\d)\/\1/.test(s.status()), 5000);
    check('4.B1 dead port on `ponder`: no uncaught exception and ponder resumes on the new link', uncaught.length === 0 && s.ports.length === 2 && /ponder (\d)\/\1/.test(s.status()), { u: uncaught, ports: s.ports.length, st: s.status() });
    s.cleanup();
  }
  // 4.C `stop` sent on a board change
  {
    const s = fresh(); await wait(s);
    s.setPosition(START, null, { bottomTurn: true });
    await waitFor(() => /BEST/.test(s.status()), 4000);
    kill(s);
    uncaught.length = 0;
    const next = s.chess.applyUci(START, 'e2e4');
    s.setPosition(next, 'e2e4', { bottomTurn: false });          // key change -> `stop`
    await waitFor(() => /ponder (\d)\/\1/.test(s.status()), 5000);
    check('4.C1 dead port on `stop` (board change): no uncaught exception, state recovers', uncaught.length === 0 && s.ports.length === 2 && /ponder (\d)\/\1/.test(s.status()), { u: uncaught, ports: s.ports.length, st: s.status() });
    s.cleanup();
  }
  // 4.D `stop-all` from a button (forceRefresh)
  {
    const s = fresh(); await wait(s);
    s.setPosition(START, null, { bottomTurn: true });
    await waitFor(() => /BEST/.test(s.status()), 4000);
    const btns = s.doc.created.filter((e) => e.tag === 'button');
    kill(s);
    uncaught.length = 0;
    let threw = null;
    try { btns[1].listeners.click(); } catch (e) { threw = e; }   // "Me:" colour button -> forceRefresh -> stop-all
    check('4.D1 dead port on `stop-all` from a button click: the click handler does not throw', threw === null && uncaught.length === 0, { threw: threw && threw.message, u: uncaught });
    await waitFor(() => /BEST/.test(s.status()), 4000);
    check('4.D2 the panel recovers after the click', /BEST/.test(s.status()) || /thinking/.test(s.status()), s.status());
    s.cleanup();
  }
  // 4.E book-path `stop-all`
  {
    const s = fresh({ settings: { on: true, color: 'black' } }); await wait(s);
    s.setPosition(START, null, { flipped: true, bottomTurn: false });
    await sleep(300);
    kill(s);
    uncaught.length = 0;
    s.setPosition(BARNES, 'f2f3', { flipped: true, bottomTurn: true });
    await waitFor(() => /BOOK PATH/.test(s.status()), 4000);
    check('4.E1 dead port on the book path: no uncaught exception, BOOK PATH still shown', uncaught.length === 0 && /BOOK PATH/.test(s.status()), { u: uncaught, st: s.status() });
    s.cleanup();
  }
  // 4.F a healthy link is untouched by the change
  {
    const s = fresh(); await wait(s);
    s.setPosition(START, null, { bottomTurn: true });
    await waitFor(() => /BEST/.test(s.status()), 4000);
    check('4.F1 healthy link: one port only, normal BEST', s.ports.length === 1 && /BEST/.test(s.status()), { ports: s.ports.length, st: s.status() });
    s.cleanup();
  }
  process.removeListener('uncaughtException', onUncaught);
}

(async () => {
  const only = process.argv[2];
  if (!only || only === '1') await item1();
  if (!only || only === '2') await item2();
  if (!only || only === '3') await item3();
  if (!only || only === '4') await item4();
  const failed = summary();
  process.exitCode = failed ? 1 : 0;
  setTimeout(() => process.exit(process.exitCode), 50);
})();
