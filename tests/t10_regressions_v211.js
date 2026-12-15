// Regression tests for the v2.11.0 fixes (each one failed on v2.10.0).
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const { createStack } = require('./fullstack');
const { sleep, waitFor, check, summary, PROJ } = require('./harness');

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

(async () => {
  // ---------- R1: instant cached BEST for NON-pawn, NON-capture replies (live board, no page FEN)
  {
    const s = createStack({ settings: { color: 'white' }, realEngine: false, engineSpeed: 100 });
    const C = s.chess;
    s.setPosition(START, null, { bottomTurn: true });
    await waitFor(() => /BEST/.test(s.status()), 3000);
    let fen = START, allCached = true, rounds = 0, detail = [];
    for (let round = 0; round < 3; round++) {
      // my move: first legal move in sorted order (any move is fine)
      const mine = C.legalMoves(C.parseFen(fen)).map((m) => m.uci).sort().find((u) => {
        const pos = C.parseFen(fen); const pc = pos.g[+u[1] - 1][u.charCodeAt(0) - 97]; return pc && pc.toLowerCase() !== 'p';
      });
      fen = C.applyUci(fen, mine);
      s.setPosition(fen, mine, { bottomTurn: false });
      await waitFor(() => /ponder (\d)\/\1/.test(s.status()), 5000);
      // opponent: a pondered reply (fake engine returns moves in sorted order) that is a quiet PIECE move
      const pos = C.parseFen(fen);
      const top5 = C.legalMoves(pos).map((m) => m.uci).sort().slice(0, 5);
      const quiet = top5.find((u) => { const pc = pos.g[+u[1] - 1][u.charCodeAt(0) - 97]; const cap = pos.g[+u[3] - 1][u.charCodeAt(2) - 97]; return pc.toLowerCase() !== 'p' && !cap; });
      if (!quiet) break;
      rounds++;
      fen = C.applyUci(fen, quiet);
      const before = s.log.searches.length;
      s.setPosition(fen, quiet, { bottomTurn: true });
      await waitFor(() => /BEST/.test(s.status()) && !/thinking/.test(s.status()), 4000);
      const cached = /⚡/.test(s.status()) && s.log.searches.length === before;
      detail.push({ quiet, st: s.status(), newSearches: s.log.searches.length - before });
      if (!cached) allCached = false;
    }
    check('R1 quiet piece replies (halfmove clock increments) are answered from the ponder cache', rounds >= 1 && allCached, detail);
    s.cleanup();
  }

  // ---------- R2: Auto Play is never restored from storage
  {
    const s = createStack({ settings: { autoPlay: true, color: 'black', on: true }, realEngine: false });
    await sleep(150);
    const btns = s.doc.created.filter((e) => e.tag === 'button');
    s.setPosition(START, null, { bottomTurn: true });
    await waitFor(() => btns.length >= 3, 2000);
    await sleep(100);
    check('R2 a stored autoPlay=true is ignored (Auto Play starts OFF)', btns[2] && /Auto Play: OFF/.test(btns[2].textContent), btns[2] && btns[2].textContent);
    check('R2b other stored settings (colour) are still restored', btns[1] && /black/.test(btns[1].textContent), btns[1] && btns[1].textContent);
    s.cleanup();
  }

  // ---------- R3: clocks are positional: Me=white on a FLIPPED board
  {
    const s = createStack({ settings: { color: 'white' }, realEngine: false, engineSpeed: 100 });
    // Flipped: Black is at the bottom. White to move => the TOP clock runs.
    s.setPosition(START, null, { flipped: true, bottomTurn: false });
    const ok = await waitFor(() => /BEST/.test(s.status()), 3000);
    check('R3 Me=white on a flipped board: White to move is recognised from the clocks', ok && !/opp/.test(s.status()), s.status());
    s.cleanup();
  }

  // ---------- R4: a dropped port (service-worker restart) must not leave "thinking…" forever
  {
    const s = createStack({ settings: { color: 'white' }, realEngine: false, engineSpeed: 20 }); // ~325 ms search
    s.setPosition(START, null, { bottomTurn: true });
    await waitFor(() => /thinking/.test(s.status()), 2000);
    s.dropLink();
    const recovered = await waitFor(() => /BEST/.test(s.status()), 6000);
    check('R4 request is re-issued after the engine link drops and BEST is delivered', recovered, s.status());
    s.cleanup();
  }

  // ---------- R5: an engine error must back off, not retry every tick
  {
    const s = createStack({ settings: { color: 'white' }, realEngine: false, engineSpeed: 100 });
    s.setPosition(START, null, { bottomTurn: true });
    await waitFor(() => /BEST/.test(s.status()), 3000);
    const lastAnalyze = s.sent.filter((m) => m.type === 'analyze').pop();
    const base = s.sent.filter((m) => m.type === 'analyze').length;
    s.injectToContent({ type: 'error', id: lastAnalyze.id, message: 'synthetic failure' });
    await sleep(700);
    const during = s.sent.filter((m) => m.type === 'analyze').length - base;
    check('R5 no analyze flood right after an engine error (back-off)', during === 0, during);
    check('R5b error is reported to the user', /engine error/.test(s.status()), s.status());
    const retried = await waitFor(() => s.sent.filter((m) => m.type === 'analyze').length > base, 3000);
    check('R5c the request is retried after the back-off', retried);
    // An error that belongs to an obsolete request is ignored
    const base2 = s.sent.filter((m) => m.type === 'analyze').length;
    s.injectToContent({ type: 'error', id: -5, message: 'stale' });
    await sleep(300);
    check('R5d error of an obsolete request id is ignored', !/stale/.test(s.status()));
    s.cleanup();
  }

  // ---------- R6: orphaned content script (extension reloaded) shuts itself down
  {
    const s = createStack({ settings: {}, realEngine: false });
    s.setPosition(START, null, { bottomTurn: true });
    await waitFor(() => /BEST/.test(s.status()), 3000);
    const panel = s.doc.created.find((e) => e.tag === 'div' && e.style && e.style.position === 'fixed' && e.style.bottom === '6px');
    s.killExtension();
    await sleep(150);
    const sentBefore = s.sent.length;
    await sleep(300);
    check('R6 orphaned content script removes its panel', panel && panel.attached === false);
    check('R6b orphaned content script stops sending engine messages', s.sent.length === sentBefore);
    s.cleanup();
  }

  // ---------- R7: Chess.com figurine move list (icon letter + square) is read as proper SAN
  {
    const src = fs.readFileSync(path.join(PROJ, 'content.js'), 'utf8');
    const a = src.indexOf('  function extractSanToken(node) {');
    const b = src.indexOf('  function recoverHistoryFromMoveList');
    const sb = {};
    vm.createContext(sb);
    vm.runInContext(src.slice(a, b), sb);
    const mkNode = (text, fig) => ({
      getAttribute: () => null, textContent: text,
      querySelector: (sel) => (fig && sel === '[data-figurine]' ? { getAttribute: (n) => (n === 'data-figurine' ? fig : null) } : null),
    });
    check('R7 icon-only knight move "f3" + figurine N => Nf3', vm.runInContext('extractSanToken', sb)(mkNode('f3', 'N')) === 'Nf3');
    check('R7b plain pawn move stays a pawn move', vm.runInContext('extractSanToken', sb)(mkNode('e4', null)) === 'e4');
    check('R7c text SAN is untouched', vm.runInContext('extractSanToken', sb)(mkNode('Nxe5+', 'N')) === 'Nxe5+');
  }

  const failed = summary();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
