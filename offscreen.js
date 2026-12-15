'use strict';

// Stockfish lives in the offscreen document (MV3).
//
// Jobs sent to the single engine worker:
//   main   - analysis of the position the user must move in (high priority)
//   ponder - background analysis while the opponent is thinking (low priority,
//            always preempted by a main request, never blocks it)
//
// Results are cached by normalized position key (placement + side to move +
// effective castling + capturable en-passant). Every reply carries that key so
// the content script can reject anything that belongs to another position.

const ENGINE_FILE = 'engine/stockfish-19-lite-single.js';
const MOVE_TIME_MS = 6500;
// Ultra-fast Auto Play profile: return a legal, shallow engine choice quickly.
// This intentionally prioritizes response time over playing strength.
const AUTO_PLAY_MOVE_TIME_MS = 30;
const HASH_MB = 128;
const MAIN_MULTIPV = 1; // only one BEST MOVE is displayed
const WATCHDOG_EXTRA_MS = 15000;
const MAX_RESTARTS = 5;

// Ponder a broader set of plausible opponent replies while the opponent thinks.
const PONDER_ROOT_MS = 1300;
const PONDER_CHILD_MS = 3200;
// When Auto Play is enabled, prepare likely replies with a compact budget so
// an opponent move can be answered from cache without a multi-second wait.
const AUTO_PONDER_ROOT_MS = 100;
const AUTO_PONDER_CHILD_MS = 75;
const PONDER_MAX_MOVES = 5;
const PONDER_WINDOW_CP = 250;
const CACHE_MAX = 128;
// A cached result may only answer a request whose own quality requirement it
// meets. `quality` of an entry is the search time (ms) that produced it.
// Normal analysis accepts anything at least as good as the standard ponder
// budget (that is the designed "instant BEST MOVE" path); Auto Play's very
// short searches (30 ms main, 75 ms ponder) are therefore never served as the
// answer to a normal request.
const MIN_QUALITY_NORMAL = PONDER_CHILD_MS;
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const SF = (typeof self !== 'undefined' && self.SF19Chess) || null;

let worker = null;
let ready = false;
let searching = false; // true from `go` until the matching `bestmove` arrives
let current = null; // job currently inside the engine
let pending = null; // newest main request waiting for the engine
let ponderPlan = null; // background plan (at most one)
let watchdog = null;
let multipvLines = {}; // working lines for the newest depth
let multipvDepthFloor = 0;
let multipvCompleteLines = {}; // last depth with a complete MultiPV set
let multipvCompleteDepth = 0;
let engineMultipv = 0;
let mateCandidate = null;
let mateCandidateDepth = 0;
let mateCandidateScore = null;
let mateStableDepths = 0;
let mateStopSent = false;
let restartCount = 0;
let restartTimer = null;
let engineDead = false; // restart budget exhausted; requests are answered with an error
let reviveTimer = null;
const REVIVE_AFTER_MS = 30000;

const analysisCache = new Map(); // key -> {move, lines, depth, source, quality}
const lastIdByPort = new Map(); // sourcePortId -> highest request id seen

function reply(req, msg) {
  if (!req || !req.sourcePortId) return;
  chrome.runtime.sendMessage({
    target: 'background',
    sourcePortId: req.sourcePortId,
    id: req.id,
    ...msg,
  }).catch(() => {});
}

function send(cmd) {
  if (worker) worker.postMessage(cmd);
}

// Who (if anyone) is waiting for the result of a job.
function jobTarget(job) {
  if (!job) return null;
  return job.promoted || (job.kind === 'main' ? job.req : null);
}

// ----------------------------------------------------------------------
// Cache
// ----------------------------------------------------------------------
// Minimum entry quality a request of this kind accepts.
function requiredQuality(autoPlay) {
  return autoPlay ? AUTO_PLAY_MOVE_TIME_MS : MIN_QUALITY_NORMAL;
}

// Peek (no LRU refresh): does the cache already hold a result of at least this quality?
function cacheSatisfies(key, minQuality) {
  const e = analysisCache.get(key);
  return !!e && e.quality >= minQuality;
}

function ponderChildBudget(plan) {
  return plan.autoPlay ? AUTO_PONDER_CHILD_MS : PONDER_CHILD_MS;
}

function cacheGet(key, minQuality) {
  const e = analysisCache.get(key);
  if (!e) return null;
  if (typeof minQuality === 'number' && e.quality < minQuality) return null; // too shallow for this request
  analysisCache.delete(key);
  analysisCache.set(key, e); // refresh LRU order
  return e;
}

function cachePut(key, entry) {
  if (!key || !entry || !entry.move) return;
  const old = analysisCache.get(key);
  if (old && old.quality >= entry.quality) {
    analysisCache.delete(key);
    analysisCache.set(key, old);
    return;
  }
  analysisCache.delete(key);
  analysisCache.set(key, entry);
  while (analysisCache.size > CACHE_MAX) {
    analysisCache.delete(analysisCache.keys().next().value);
  }
}

function safePositionCommand(fen, supplied) {
  const fallback = 'position fen ' + fen;
  if (typeof supplied !== 'string') return { command: fallback, historyFallback: false };
  const cmd = supplied.trim();
  const movePattern = String.raw`[a-h][1-8][a-h][1-8][qrbn]?`;
  const moveList = String.raw`(?:${movePattern})(?:\s+${movePattern})*`;
  const fenPattern = String.raw`[rnbqkpRNBQKP1-8/]+ [wb] (?:-|K?Q?k?q?) (?:-|[a-h][36]) \d+ [1-9]\d*`;
  let rootFen = null;
  let moves = [];

  if (cmd === 'position startpos') {
    rootFen = START_FEN;
  } else {
    const startMatch = new RegExp('^position startpos moves (' + moveList + ')$').exec(cmd);
    if (startMatch) {
      rootFen = START_FEN;
      moves = startMatch[1].trim().split(/\s+/);
    } else {
      const fenMatch = new RegExp('^position fen (' + fenPattern + ')(?: moves (' + moveList + '))?$').exec(cmd);
      if (fenMatch) {
        rootFen = fenMatch[1];
        if (fenMatch[2]) moves = fenMatch[2].trim().split(/\s+/);
      }
    }
  }

  // Syntax alone is not enough: a syntactically valid UCI history can still
  // describe a different board. Replay every move and compare the final state
  // with the requested FEN before allowing Stockfish to consume that history.
  if (!rootFen || !SF || !SF.parseFen(rootFen) || !SF.positionKey(fen)) {
    return { command: fallback, historyFallback: !!supplied };
  }
  let replayFen = rootFen;
  for (const move of moves) {
    replayFen = SF.applyUci(replayFen, move);
    if (!replayFen) return { command: fallback, historyFallback: true };
  }
  if (SF.positionKey(replayFen) !== SF.positionKey(fen)) {
    return { command: fallback, historyFallback: true };
  }
  return { command: cmd, historyFallback: false };
}

function cacheKeyFor(fen, positionCmd) {
  const base = SF ? SF.positionKey(fen) : fen;
  if (!base) return null;
  // The halfmove clock changes 50/75-move draw handling. It is not part of
  // repetition identity, but it must be part of an evaluation-cache identity.
  const fields = String(fen).trim().split(/\s+/);
  const halfmove = fields.length >= 5 && /^\d+$/.test(fields[4]) ? fields[4] : '0';
  const m = /\bmoves\s+(.+)$/.exec(positionCmd || '');
  const history = m
    ? '\u241f' + positionCmd.slice(0, positionCmd.indexOf(' moves ')) + ' ' + m[1]
    : '';
  return base + '\u241e' + 'hm=' + halfmove + history;
}

function appendPositionMove(positionCmd, uci) {
  if (!positionCmd || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci || '')) return null;
  return positionCmd + (positionCmd.includes(' moves ') ? ' ' : ' moves ') + uci;
}

// Make sure the first line is the move the engine actually returned.
function normalizeLines(best, lines) {
  if (lines[0] && lines[0].move === best) return lines;
  const idx = lines.findIndex((L) => L.move === best);
  if (idx > 0) return [lines[idx]].concat(lines.filter((_, i) => i !== idx));
  return [{ move: best, depth: lines[0] ? lines[0].depth : 0 }];
}

// ----------------------------------------------------------------------
// Engine lifecycle
// ----------------------------------------------------------------------
function startEngine() {
  clearTimeout(watchdog);
  clearTimeout(restartTimer);
  try {
    if (worker) worker.terminate();
  } catch (e) {}
  worker = null;
  ready = false;
  searching = false;
  current = null;
  engineMultipv = 0;
  multipvLines = {};
  multipvDepthFloor = 0;
  multipvCompleteLines = {};
  multipvCompleteDepth = 0;
  mateCandidate = null;
  mateCandidateDepth = 0;
  mateCandidateScore = null;
  mateStableDepths = 0;
  mateStopSent = false;

  try {
    worker = new Worker(chrome.runtime.getURL(ENGINE_FILE));
  } catch (e) {
    reply(jobTarget(current) || pending, {
      type: 'error',
      message: 'Cannot start engine: ' + e.message,
    });
    return;
  }

  worker.onmessage = (ev) => {
    const d = ev.data;
    const line = typeof d === 'string' ? d : (d && typeof d.data === 'string' ? d.data : '');
    if (line) onLine(line);
  };

  worker.onerror = () => {
    ready = false;
    searching = false;
    reply(jobTarget(current) || pending, {
      type: 'error',
      message: 'Engine error / files missing. Check engine/ folder.',
    });
    ponderPlan = null;
    current = null;
    scheduleRestart();
  };

  send('uci');
}

function scheduleRestart() {
  if (restartCount >= MAX_RESTARTS) {
    const waiting = jobTarget(current) || pending;
    engineDead = true;
    pending = null;
    ponderPlan = null;
    current = null;
    searching = false;
    reply(waiting, {
      type: 'error',
      message: 'Engine failed repeatedly; retrying in 30 s (or reload the extension).',
    });
    // Do not stay dead forever: give the engine one more fresh chance later.
    clearTimeout(reviveTimer);
    reviveTimer = setTimeout(() => {
      engineDead = false;
      restartCount = 0;
      startEngine();
    }, REVIVE_AFTER_MS);
    return;
  }
  restartCount++;
  clearTimeout(restartTimer);
  restartTimer = setTimeout(() => startEngine(), 1500 + restartCount * 500);
}

function collectLines() {
  const required = current && current.multipv ? current.multipv : 1;
  const workingIndexes = Object.keys(multipvLines).map(Number);
  const completeWorking = workingIndexes.length >= required &&
    Array.from({ length: required }, (_, i) => i + 1).every((idx) => !!multipvLines[idx]);
  const source = completeWorking ? multipvLines : multipvCompleteLines;
  return Object.keys(source).map(Number).sort((a, b) => a - b).map((k) => source[k]);
}

function rememberCompleteMultiPv() {
  if (!current) return;
  const required = current.multipv || 1;
  const complete = Array.from({ length: required }, (_, i) => i + 1)
    .every((idx) => !!multipvLines[idx]);
  if (complete) {
    multipvCompleteLines = Object.assign({}, multipvLines);
    multipvCompleteDepth = multipvDepthFloor;
  }
}

function onLine(line) {
  if (line === 'uciok') {
    send('setoption name Hash value ' + HASH_MB);
    send('setoption name Threads value 1');
    send('setoption name MultiPV value ' + MAIN_MULTIPV);
    engineMultipv = MAIN_MULTIPV;
    send('isready');
    return;
  }

  if (line === 'readyok') {
    ready = true;
    restartCount = 0; // successful boot
    pump();
    return;
  }

  if (line.startsWith('info ') && line.includes(' pv ') && current && !current.cancelled) {
    if (/ (lowerbound|upperbound)/.test(line)) return;
    const depth = /\bdepth (\d+)/.exec(line);
    const score = /\bscore (cp|mate) (-?\d+)/.exec(line);
    const pv = /\bpv (\S+)/.exec(line);
    const mpv = /\bmultipv (\d+)/.exec(line);
    if (!depth || !score || !pv) return;

    const d = +depth[1];
    const idx = mpv ? +mpv[1] : 1;

    // Drop stale shallower multipv entries when a new deeper iteration starts
    if (d > multipvDepthFloor) {
      multipvDepthFloor = d;
      multipvLines = {};
    }
    // Ignore info from an older depth still in flight
    if (d < multipvDepthFloor) return;

    multipvLines[idx] = {
      depth: d,
      scoreType: score[1],
      score: +score[2],
      move: pv[1],
    };
    rememberCompleteMultiPv();

    const target = jobTarget(current);
    const currentTop = multipvLines[1];
    if (currentTop && currentTop.scoreType === 'mate' && currentTop.score !== 0) {
      const nextDepth = currentTop.depth > mateCandidateDepth;
      if (mateCandidate === currentTop.move && mateCandidateScore === currentTop.score && nextDepth) {
        mateStableDepths++;
      } else if (nextDepth || mateCandidate !== currentTop.move || mateCandidateScore !== currentTop.score) {
        mateStableDepths = 1;
      }
      mateCandidate = currentTop.move;
      mateCandidateScore = currentTop.score;
      mateCandidateDepth = currentTop.depth;
      // Stop on an immediate forced mate, or after the same mate score and
      // best move survive successive deeper iterations. Negative mate scores
      // are handled too, but are never treated as a mate-in-one win.
      if (!mateStopSent && ((currentTop.score > 0 && currentTop.score === 1) || mateStableDepths >= 2)) {
        mateStopSent = true;
        send('stop');
      }
    } else if (currentTop && currentTop.depth > mateCandidateDepth) {
      mateCandidate = null;
      mateCandidateScore = null;
      mateCandidateDepth = currentTop.depth;
      mateStableDepths = 0;
    }
    if (target) {
      reply(target, {
        type: 'info',
        depth: multipvDepthFloor,
        lines: collectLines(),
        id: target.id,
        key: current.key || null,
        historyFallback: !!current.historyFallback,
      });
    }
    return;
  }

  if (line.startsWith('bestmove')) {
    clearTimeout(watchdog);
    searching = false;
    const done = current;
    const m = /^bestmove (\S+)/.exec(line);
    const lines = collectLines();
    multipvLines = {};
    multipvDepthFloor = 0;
    current = null;
    finishJob(done, m ? m[1] : null, lines);
    pump();
  }
}

// ----------------------------------------------------------------------
// Job completion
// ----------------------------------------------------------------------
function finishJob(done, best, lines) {
  if (!done || done.cancelled) return; // obsolete: never cached, never shown
  const hasMove = !!best && best !== '(none)' && best !== '0000';

  if (done.kind === 'ponder' && !done.promoted) {
    const plan = done.plan;
    if (!plan || plan !== ponderPlan) return;
    if (done.stage === 'root') {
      onPonderRoot(plan, lines);
      return;
    }
    if (hasMove) {
      const nl = normalizeLines(best, lines);
      cachePut(done.cacheKey || done.key, {
        move: best, lines: nl, depth: nl[0] ? nl[0].depth || 0 : 0,
        source: 'ponder', quality: done.movetime, historyFallback: !!done.historyFallback,
      });
    }
    plan.done++;
    ponderStatus(plan);
    return;
  }

  const target = done.promoted || done.req;
  let outLines = lines;
  if (hasMove) {
    outLines = normalizeLines(best, lines);
    if (done.key) {
      cachePut(done.cacheKey || done.key, {
        move: best, lines: outLines, depth: outLines[0] ? outLines[0].depth || 0 : 0,
        source: done.kind === 'ponder' ? 'ponder' : 'main', quality: done.movetime,
        historyFallback: !!done.historyFallback,
      });
    }
  }
  reply(target, {
    type: 'best',
    move: best || (lines[0] && lines[0].move) || '(none)',
    lines: outLines,
    id: target.id,
    key: done.key || null,
    historyFallback: !!done.historyFallback,
  });
}

// ----------------------------------------------------------------------
// Ponder (background analysis of the opponent's likely replies)
// ----------------------------------------------------------------------
function scoreToCp(L) {
  if (L.scoreType === 'mate') return L.score > 0 ? 100000 - L.score : -100000 - L.score;
  return typeof L.score === 'number' ? L.score : 0;
}

function ponderStatus(plan) {
  reply({ id: plan.id, sourcePortId: plan.sourcePortId }, {
    type: 'ponder-status',
    id: plan.id,
    key: plan.rootKey,
    done: plan.done,
    total: plan.total,
  });
}

function onPonderRoot(plan, lines) {
  plan.stage = 'children';
  if (!lines.length) { ponderPlan = null; return; }
  const bestCp = scoreToCp(lines[0]);
  const included = [];
  for (const L of lines) {
    if (included.length >= PONDER_MAX_MOVES) break;
    if (bestCp - scoreToCp(L) > PONDER_WINDOW_CP) continue;
    const fen = SF.applyUci(plan.rootFen, L.move);
    if (!fen || !SF.hasLegalMoves(fen)) continue;
    const key = SF.positionKey(fen);
    const positionCmd = appendPositionMove(plan.positionCmd, L.move);
    const cacheKey = cacheKeyFor(fen, positionCmd);
    if (!key || !positionCmd || !cacheKey) continue;
    included.push({ fen, key, cacheKey, positionCmd, move: L.move });
  }
  plan.children = included.filter((c) => !cacheSatisfies(c.cacheKey, ponderChildBudget(plan)));
  plan.total = included.length;
  plan.done = included.length - plan.children.length;
  ponderStatus(plan);
}

function nextPonderJob() {
  const plan = ponderPlan;
  if (!plan) return null;
  const req = { id: plan.id, sourcePortId: plan.sourcePortId };
  if (plan.stage === 'root') {
    return {
      kind: 'ponder', stage: 'root', plan, req, key: plan.rootKey,
      historyFallback: !!plan.historyFallback, cacheKey: cacheKeyFor(plan.rootFen, plan.positionCmd), fen: plan.rootFen,
      positionCmd: plan.positionCmd,
      movetime: plan.autoPlay ? AUTO_PONDER_ROOT_MS : PONDER_ROOT_MS,
      multipv: PONDER_MAX_MOVES,
    };
  }
  while (plan.next < plan.children.length) {
    const c = plan.children[plan.next++];
    if (cacheSatisfies(c.cacheKey, ponderChildBudget(plan))) { plan.done++; continue; }
    return {
      kind: 'ponder', stage: 'child', plan, req, key: c.key, cacheKey: c.cacheKey,
      historyFallback: !!plan.historyFallback, fen: c.fen, positionCmd: c.positionCmd,
      movetime: plan.autoPlay ? AUTO_PONDER_CHILD_MS : PONDER_CHILD_MS,
      multipv: 1,
    };
  }
  ponderPlan = null;
  return null;
}

// ----------------------------------------------------------------------
// Scheduling
// ----------------------------------------------------------------------
function mainJob(req) {
  return {
    kind: 'main', req, key: req.key || null, cacheKey: req.cacheKey || req.key || null,
    fen: req.fen, positionCmd: req.positionCmd || ('position fen ' + req.fen),
    historyFallback: !!req.historyFallback,
    movetime: req.autoPlay ? AUTO_PLAY_MOVE_TIME_MS : MOVE_TIME_MS,
    multipv: MAIN_MULTIPV,
  };
}

// Engine is free: main requests always go first, ponder only when nothing waits.
function pump() {
  if (!ready || searching) return;
  if (pending) {
    const p = pending;
    pending = null;
    run(mainJob(p));
    return;
  }
  const job = nextPonderJob();
  if (job) run(job);
}

function run(job) {
  current = job;
  searching = true;
  multipvLines = {};
  multipvDepthFloor = 0;
  multipvCompleteLines = {};
  multipvCompleteDepth = 0;
  mateCandidate = null;
  mateCandidateDepth = 0;
  mateCandidateScore = null;
  mateStableDepths = 0;
  mateStopSent = false;
  if (engineMultipv !== job.multipv) {
    send('setoption name MultiPV value ' + job.multipv);
    engineMultipv = job.multipv;
  }
  send(job.positionCmd || ('position fen ' + job.fen));
  send('go movetime ' + job.movetime);

  clearTimeout(watchdog);
  watchdog = setTimeout(() => {
    if (searching && current === job) {
      const target = jobTarget(job);
      if (!job.cancelled && target) pending = target;
      if (job.kind === 'ponder') ponderPlan = null;
      current = null;
      searching = false;
      scheduleRestart();
    }
  }, job.movetime + WATCHDOG_EXTRA_MS);
}

function cancelCurrent() {
  if (!current) return;
  current.cancelled = true;
  multipvLines = {};
  multipvDepthFloor = 0;
  if (searching) send('stop');
}

// Cancel obsolete work that belongs to one content-script port.
// keepPonder: a plain `stop` (position changed) leaves the ponder plan alone,
// because the new position may be exactly the reply being pondered.
function cancelForPort(portId, keepPonder) {
  if (pending && pending.sourcePortId === portId) pending = null;
  if (!keepPonder && ponderPlan && ponderPlan.sourcePortId === portId) ponderPlan = null;
  if (current && !current.cancelled && current.req.sourcePortId === portId) {
    if (keepPonder && current.kind === 'ponder' && !current.promoted) return;
    cancelCurrent();
  }
}

function acceptId(msg) {
  if (typeof msg.id !== 'number') return true;
  const last = lastIdByPort.get(msg.sourcePortId);
  if (last !== undefined && msg.id < last) return false; // out-of-order, obsolete
  lastIdByPort.set(msg.sourcePortId, msg.id);
  return true;
}

function analyze(req) {
  if (engineDead) {
    // Without this, a request would wait forever for an engine that is not
    // coming back and the page would sit on "thinking…".
    reply(req, { type: 'error', message: 'Engine unavailable; retrying shortly.' });
    return;
  }
  if (!worker) startEngine();
  if (SF && (!SF.parseFen(req.fen) || !SF.positionKey(req.fen))) {
    reply(req, { type: 'error', message: 'Invalid or unreadable board position (FEN).' });
    return;
  }
  req.key = SF ? SF.positionKey(req.fen) : null;
  const safePosition = safePositionCommand(req.fen, req.positionCmd);
  req.positionCmd = safePosition.command;
  req.historyFallback = safePosition.historyFallback;
  req.cacheKey = cacheKeyFor(req.fen, req.positionCmd);

  // 1) Already analysed with the same move history (typically pondered while
  // the opponent was thinking). Repetition-sensitive histories never collide.
  const needQuality = requiredQuality(req.autoPlay === true);
  const hit = req.cacheKey ? cacheGet(req.cacheKey, needQuality) : null;
  if (hit) {
    cancelForPort(req.sourcePortId); // anything still running for this port is obsolete
    reply(req, {
      type: 'best', move: hit.move, lines: hit.lines, id: req.id,
      key: req.key, cached: true, source: hit.source, historyFallback: !!hit.historyFallback,
    });
    return;
  }

  // 2) The engine is already searching exactly this position as a ponder job:
  //    let it finish and answer from it instead of restarting from scratch.
  const c = current;
  if (c && !c.cancelled && c.kind === 'ponder' && c.stage === 'child' && !c.promoted &&
      c.cacheKey && c.cacheKey === req.cacheKey && c.req.sourcePortId === req.sourcePortId &&
      c.movetime >= needQuality) {
    if (pending && pending.sourcePortId === req.sourcePortId) pending = null;
    c.promoted = req;
    if (ponderPlan && ponderPlan.sourcePortId === req.sourcePortId) ponderPlan = null;
    return;
  }

  // 3) Unexpected position: fresh analysis, preempting any background work
  cancelForPort(req.sourcePortId);
  if (!ready) {
    pending = req;
    return;
  }
  if (searching) {
    // Newer position wins - never let old lines reach the UI
    pending = req;
    if (current && !current.cancelled) cancelCurrent();
    return;
  }
  run(mainJob(req));
}

function ponder(req) {
  if (!SF || engineDead) return;
  const key = SF.positionKey(req.fen);
  if (!key) return;
  const safePosition = safePositionCommand(req.fen, req.positionCmd);
  const positionCmd = safePosition.command;
  cancelForPort(req.sourcePortId);
  ponderPlan = {
    sourcePortId: req.sourcePortId, id: req.id, rootFen: req.fen, rootKey: key,
    positionCmd, historyFallback: safePosition.historyFallback,
    autoPlay: req.autoPlay === true,
    stage: 'root', children: [], next: 0, total: 0, done: 0,
  };
  pump();
}

// Messages for the engine come from the extension's service worker. A content
// script (always inside a tab) or another extension must not be able to drive
// the engine or forge a port id by calling runtime.sendMessage itself.
function isInternalSender(sender) {
  if (!sender) return true; // test doubles only; real Chrome always supplies it
  if (sender.tab) return false;
  const own = chrome.runtime && chrome.runtime.id;
  if (sender.id && own && sender.id !== own) return false;
  return true;
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || msg.target !== 'offscreen') return;
  if (!isInternalSender(sender)) return;

  if (msg.type === 'analyze' && typeof msg.fen === 'string') {
    if (!acceptId(msg)) return;
    analyze({
      id: msg.id, fen: msg.fen, positionCmd: msg.positionCmd,
      autoPlay: msg.autoPlay === true, sourcePortId: msg.sourcePortId,
    });
  } else if (msg.type === 'ponder' && typeof msg.fen === 'string') {
    if (!acceptId(msg)) return;
    ponder({ id: msg.id, fen: msg.fen, positionCmd: msg.positionCmd,
      autoPlay: msg.autoPlay === true, sourcePortId: msg.sourcePortId });
  } else if (msg.type === 'stop') {
    cancelForPort(msg.sourcePortId, true);
  } else if (msg.type === 'stop-all') {
    cancelForPort(msg.sourcePortId, false);
  } else if (msg.type === 'port-closed') {
    cancelForPort(msg.sourcePortId, false);
    lastIdByPort.delete(msg.sourcePortId);
  }
});

startEngine();
