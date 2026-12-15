'use strict';

// Thin MV3 service worker. Real Stockfish lives in the offscreen document
// so the engine survives service-worker suspension and has a proper Worker context.

const OFFSCREEN_URL = 'offscreen.html';
const OFFSCREEN_REASON = 'WORKERS'; // closest valid reason for long-lived Worker/WASM

let creatingOffscreen = null;
let closingOffscreen = null;
const ports = new Map(); // id -> port (content script ports)

// The engine (Stockfish WASM + 128 MB hash) only exists while at least one
// chess tab is connected. After the last tab disconnects the offscreen document
// is closed once this grace period has passed (long enough to survive a page
// reload or a move between pages). It is deliberately shorter than the ~30 s
// after which Chrome suspends an idle service worker, so the timer can fire.
const IDLE_CLOSE_MS = 20000;
let idleTimer = null;

function cancelIdleClose() {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleClose() {
  cancelIdleClose();
  if (ports.size > 0) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    closeIfIdle().catch(() => {});
  }, IDLE_CLOSE_MS);
  // In a browser setTimeout returns a number (no-op here); under Node (tests)
  // an unref'd timer does not keep the process alive.
  if (idleTimer && typeof idleTimer.unref === 'function') idleTimer.unref();
}

async function closeIfIdle() {
  if (ports.size > 0 || closingOffscreen) return;
  if (creatingOffscreen) {
    try { await creatingOffscreen; } catch (_) {}
  }
  if (ports.size > 0) return;
  if (typeof chrome.offscreen.closeDocument !== 'function') return;
  const existing = await chrome.offscreen.hasDocument().catch(() => false);
  // A tab may have connected while we were awaiting: never close under it.
  if (!existing || ports.size > 0 || closingOffscreen) return;
  closingOffscreen = chrome.offscreen.closeDocument()
    .catch(() => {})
    .finally(() => { closingOffscreen = null; });
  await closingOffscreen;
}

async function ensureOffscreen() {
  // A close that is already in flight must finish before a new document can
  // be created, otherwise createDocument() fails with "only one offscreen
  // document may be created".
  if (closingOffscreen) await closingOffscreen;
  // A creation already in flight must be awaited FIRST. hasDocument() can
  // report true while the document is still loading; sending a message at that
  // moment reaches a page whose script has not registered its listener yet.
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }
  const existing = await chrome.offscreen.hasDocument().catch(() => false);
  if (existing) return;

  // Another caller may have started creating while we awaited hasDocument().
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  const reason = (chrome.offscreen.Reason && chrome.offscreen.Reason.WORKERS)
    || chrome.offscreen.Reason.BLOBS
    || 'BLOBS';

  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: [reason],
    justification: 'Host Stockfish WASM worker for chess analysis',
  });

  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

// Deliver a message to the offscreen document. If the document was closed or
// crashed ("Receiving end does not exist") re-create it and try again a few
// times instead of failing the user's request on the first hiccup.
// `create: false` is for cleanup messages (port-closed): they must never bring
// a closed engine back to life just to tell it that a tab went away.
async function sendToOffscreen(message, { create = true } = {}) {
  if (!create) {
    if (closingOffscreen) await closingOffscreen;
    if (creatingOffscreen) {
      try { await creatingOffscreen; } catch (_) {}
    }
    const exists = await chrome.offscreen.hasDocument().catch(() => false);
    if (!exists) return;
    try { await chrome.runtime.sendMessage(message); } catch (_) { /* document went away: nothing to clean */ }
    return;
  }
  let lastError = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await ensureOffscreen();
      await chrome.runtime.sendMessage(message);
      return;
    } catch (e) {
      lastError = e;
      await new Promise((resolve) => setTimeout(resolve, 120 * (attempt + 1)));
    }
  }
  throw lastError || new Error('offscreen unreachable');
}

// Request types a content script may send. `port-closed` is generated here by
// the service worker itself and must never be accepted from a page-side script.
const CONTENT_MESSAGE_TYPES = new Set(['analyze', 'ponder', 'stop', 'stop-all']);

// Internal extension messages (offscreen <-> service worker) come from
// extension pages. A content script always runs inside a tab, so any sender
// with a `tab` is rejected, as is a sender from a different extension.
// (A missing sender / id is tolerated only for test doubles; real Chrome always
// supplies both.)
function isInternalSender(sender) {
  if (!sender) return true;
  if (sender.tab) return false;
  const own = chrome.runtime && chrome.runtime.id;
  if (sender.id && own && sender.id !== own) return false;
  return true;
}

// Forward messages from content scripts to offscreen, and replies back.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'sf19') return;
  // Only this extension's own content scripts may use the engine link.
  const portOwner = port.sender && port.sender.id;
  const ownId = chrome.runtime && chrome.runtime.id;
  if (portOwner && ownId && portOwner !== ownId) return;

  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  ports.set(id, port);
  // A chess tab is here: keep the engine, and start booting it now so the
  // first analysis does not also pay the document-creation delay.
  cancelIdleClose();
  ensureOffscreen().catch(() => {});

  // Port events can arrive faster than the offscreen document can be created.
  // Serialize forwarding so a later `analyze` can never overtake its preceding
  // `stop` (or vice versa) merely because asynchronous setup completed sooner.
  let forwarding = Promise.resolve();
  const enqueue = (task) => {
    forwarding = forwarding
      .then(task)
      .catch((e) => {
        try { port.postMessage({ type: 'error', message: 'Offscreen/engine failed: ' + e.message }); }
        catch (_) {}
      });
  };

  port.onMessage.addListener((msg) => {
    // Only well-formed engine requests are forwarded.
    if (!msg || typeof msg !== 'object' || !CONTENT_MESSAGE_TYPES.has(msg.type)) return;
    enqueue(async () => {
      if (!ports.has(id)) return;
      // `target` and `sourcePortId` are spread LAST: they are internal routing
      // fields and content can override neither (a spread placed after them
      // would let `msg.target` redirect the message).
      await sendToOffscreen({
        ...msg,
        target: 'offscreen',
        sourcePortId: id,
      });
    });
  });

  port.onDisconnect.addListener(() => {
    ports.delete(id);
    scheduleIdleClose(); // no-op while other tabs are still connected
    // Queue cleanup after every message already accepted from this port.
    enqueue(async () => {
      await sendToOffscreen({
        target: 'offscreen',
        type: 'port-closed',
        sourcePortId: id,
      }, { create: false });
    });
  });
});

// Replies coming back from offscreen
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.target !== 'background') return;
  // Replies may only originate from the extension's own offscreen document,
  // never from a content script running in a web page.
  if (!isInternalSender(sender)) return;

  const port = ports.get(msg.sourcePortId);
  if (!port) {
    // The engine is answering a tab this (possibly restarted) worker does not
    // know. If nobody is connected, make sure the engine does not linger.
    if (ports.size === 0 && idleTimer === null) scheduleIdleClose();
    return;
  }

  try {
    const { target, sourcePortId, ...payload } = msg;
    port.postMessage(payload);
  } catch (_) {
    // port already closed
  }
});

// The offscreen document is NOT created at browser start or install any more:
// it is created when the first chess tab connects (see onConnect) and closed
// when the last one is gone (see scheduleIdleClose).
//
// After a service-worker restart no ports are known. If no tab reconnects
// (content scripts retry after ~400 ms) an engine left over from before the
// restart is closed once the grace period has passed.
scheduleIdleClose();
