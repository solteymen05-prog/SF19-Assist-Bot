// Verifies that the MV3 service worker preserves per-port message order while
// creating/locating the offscreen document asynchronously.
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const { check, summary, sleep } = require('./harness');

(async () => {
  const runtimeListeners = [];
  const connectListeners = [];
  const sent = [];
  let offscreenExists = false;
  let creates = 0;
  const chrome = {
    offscreen: {
      Reason: { WORKERS: 'WORKERS' },
      hasDocument: async () => { await sleep(8); return offscreenExists; },
      createDocument: async () => { creates++; await sleep(18); offscreenExists = true; },
    },
    runtime: {
      onConnect: { addListener: (fn) => connectListeners.push(fn) },
      onMessage: { addListener: (fn) => runtimeListeners.push(fn) },
      onStartup: { addListener() {} },
      onInstalled: { addListener() {} },
      sendMessage: async (msg) => { await sleep(3); sent.push(msg); },
    },
  };
  const sandbox = { chrome, console, Date, Math, Promise, Map, setTimeout, clearTimeout };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8'), sandbox);

  const messageHandlers = [];
  const disconnectHandlers = [];
  const port = {
    name: 'sf19',
    onMessage: { addListener: (fn) => messageHandlers.push(fn) },
    onDisconnect: { addListener: (fn) => disconnectHandlers.push(fn) },
    postMessage() {},
  };
  connectListeners[0](port);
  // The two messages are intentionally emitted back-to-back while offscreen
  // creation is still pending. The original unqueued code could reorder them.
  messageHandlers[0]({ type: 'stop', sourcePortId: 'spoofed' });
  messageHandlers[0]({ type: 'analyze', id: 7, fen: 'test', sourcePortId: 'spoofed' });
  await sleep(100);

  check('A1 port messages retain their original order',
    sent.length === 2 && sent[0].type === 'stop' && sent[1].type === 'analyze', sent);
  check('A2 internal port identity cannot be spoofed by content messages',
    sent.every((msg) => msg.sourcePortId !== 'spoofed') && sent[0].sourcePortId === sent[1].sourcePortId, sent);
  check('A3 offscreen document creation is deduplicated', creates === 1, creates);

  disconnectHandlers[0]();
  await sleep(80);
  check('A4 port cleanup is forwarded after previously queued messages',
    sent.length === 3 && sent[2].type === 'port-closed', sent);

  const failed = summary();
  process.exitCode = failed ? 1 : 0;
})();
