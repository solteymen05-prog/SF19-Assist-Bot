// Alien Gambit opening book: data integrity, priority rules and end-to-end book path.
const fs = require('fs');
const path = require('path');
const SF = require('../chesslib.js');
const { createStack } = require('./fullstack');
const { sleep, waitFor, check, summary, PROJ } = require('./harness');

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const book = JSON.parse(fs.readFileSync(path.join(PROJ, 'openings.json'), 'utf8'));
const keyOf = (fen) => fen.trim().split(/\s+/).slice(0, 4).join(' ');
const active = 'cfs';
const isPri = (op) => !!(op && typeof op.pri === 'string' && [...op.pri].some((c) => active.includes(c)));

function play(sans, from = START) {
  let fen = from; const fens = []; const ucis = [];
  for (const san of sans) {
    const pos = SF.parseFen(fen);
    const mv = SF.moveFromSan(pos, san);
    if (!mv) throw new Error('illegal ' + san);
    ucis.push(mv.uci);
    fen = SF.toFen(SF.applyMove(pos, mv));
    fens.push(fen);
  }
  return { fens, ucis };
}
const fmt = (u) => u.slice(0, 2) + '→' + u.slice(2, 4);

(async () => {
  // ---------- static: data integrity
  const entries = Object.entries(book);
  const alien = entries.filter(([, v]) => v.alien);
  const pri = entries.filter(([, v]) => v.pri);
  check('A1 Alien Gambit positions were added', alien.length >= 100, alien.length);
  check('A2 every entry has an ECO code and a name', entries.every(([, v]) => v.eco && v.name), null);
  check('A3 every added position is named and carries an ECO code',
    alien.every(([, v]) => /^[A-E]\d\d$/.test(v.eco) && /Alien Gambit/.test(v.name)), null);
  check('A4 priority letters are only c/f/s', pri.every(([, v]) => /^[cfs]+$/.test(v.pri)), null);
  check('A5 priority marks only positions reached by a WHITE move (Black to move)',
    pri.every(([k]) => k.split(' ')[1] === 'b'), null);
  check('A6 every key is a valid 4-field position that parses', entries.every(([k]) => !!SF.parseFen(k + ' 0 1')), null);

  // The named theory lines must all be present
  const names = new Set(alien.map(([, v]) => v.name));
  for (const n of [
    'Caro-Kann Defense: Alien Gambit, 5...h6', 'Caro-Kann Defense: Alien Gambit, 6...Kxf7',
    'Caro-Kann Defense: Alien Gambit, 7.Nf3',
    'Caro-Kann Defense: Alien Gambit, Counterstrike (7...c5 8.d5)',
    'Caro-Kann Defense: Alien Gambit, Main Attack (7...Nbd7 8.Bd3)',
    'Caro-Kann Defense: Alien Gambit, 7...Bf5 8.Ne5+', 'Caro-Kann Defense: Alien Gambit, 7...Bg4 8.Ne5+',
    'French Defense: Alien Gambit, 7.Nf3', 'Scandinavian Defense: Alien Gambit, 6.Qf3',
  ]) check('A7 line present: ' + n, names.has(n));
  check('A8 the original lichess entry for 6.Nxf7 is kept and now preferred',
    (() => { const k = keyOf(play('e4 c6 d4 d5 Nd2 dxe4 Nxe4 Nf6 Ng5 h6 Nxf7'.split(' ')).fens.pop()); return book[k] && book[k].name === 'Caro-Kann Defense: Alien Gambit' && book[k].pri === 'c'; })());

  // ---------- static: a position never offers two preferred moves (walk the whole book tree)
  {
    const seen = new Set([keyOf(START)]); const queue = [START]; let nodes = 0, conflicts = [];
    while (queue.length) {
      const fen = queue.shift(); nodes++;
      const pos = SF.parseFen(fen);
      let prefCount = 0;
      for (const mv of SF.legalMoves(pos)) {
        const next = SF.toFen(SF.applyMove(pos, mv));
        const op = book[keyOf(next)];
        if (!op) continue;
        if (pos.turn === 'w' && isPri(op)) prefCount++;
        const k = keyOf(next);
        if (!seen.has(k)) { seen.add(k); queue.push(next); }
      }
      if (prefCount > 1) conflicts.push(fen);
    }
    check('A9 no position in the book tree has two preferred White moves (' + nodes + ' positions walked)', conflicts.length === 0, conflicts.slice(0, 3));
  }

  // ---------- static: following the preferred move from the start reaches the gambit
  {
    let fen = START; const walked = [];
    const stepFor = (f) => {
      const pos = SF.parseFen(f);
      const c = SF.legalMoves(pos).filter((mv) => isPri(book[keyOf(SF.toFen(SF.applyMove(pos, mv)))]));
      return c.length === 1 ? c[0] : null;
    };
    const mv1 = stepFor(fen);
    check('A10 White\'s first preferred move is 1.e4', mv1 && mv1.uci === 'e2e4', mv1 && mv1.uci);
  }

  // ---------- end-to-end: BOOK PATH through the content script
  async function walk(label, color, flipped, plies) {
    const s = createStack({ settings: { color, on: true }, realEngine: false, engineSpeed: 100, alienPriority: true });
    let ok = true; const got = [];
    let fen = START; let last = null;
    // plies: array of [sanOfOpponentReply|null, expectedBookUci]
    s.setPosition(fen, null, { flipped, bottomTurn: !flipped });
    for (const [reply, expectUci] of plies) {
      if (reply) {
        const r = play([reply], fen); last = r.ucis[0]; fen = r.fens[0];
        s.setPosition(fen, last, { flipped, bottomTurn: !flipped });
      }
      const exp = new RegExp('BOOK PATH ' + fmt(expectUci));
      const hit = await waitFor(() => exp.test(s.status()), 4000);
      got.push(s.status());
      if (!hit) { ok = false; break; }
      // I play the book move
      const r2 = play([SF.moveFromSan(SF.parseFen(fen), expectUci) ? null : null].filter(Boolean), fen);
      const pos = SF.parseFen(fen);
      const mv = SF.legalMoves(pos).find((m) => m.uci === expectUci);
      fen = SF.toFen(SF.applyMove(pos, mv)); last = expectUci;
      s.setPosition(fen, last, { flipped, bottomTurn: flipped });
      await sleep(120);
    }
    check(label, ok, got.filter((x) => !/BOOK PATH/.test(x)).concat(ok ? [] : got.slice(-1)));
    s.cleanup();
  }
  await walk('D1 Caro-Kann: book leads White 1.e4 ... 7.Nf3 (all preferred moves)', 'white', false, [
    [null, 'e2e4'], ['c6', 'd2d4'], ['d5', 'b1d2'], ['dxe4', 'd2e4'], ['Nf6', 'e4g5'], ['h6', 'g5f7'], ['Kxf7', 'g1f3'],
  ]);
  await walk('D2 French: book leads White 1.e4 e6 ... 7.Nf3', 'white', false, [
    [null, 'e2e4'], ['e6', 'd2d4'], ['d5', 'b1d2'], ['dxe4', 'd2e4'], ['Nf6', 'e4g5'], ['h6', 'g5f7'], ['Kxf7', 'g1f3'],
  ]);
  await walk('D3 Scandinavian: book leads White 1.e4 d5 2.Nc3 ... 6.Qf3', 'white', false, [
    [null, 'e2e4'], ['d5', 'b1c3'], ['dxe4', 'c3e4'], ['Bf5', 'e4g5'], ['h6', 'g5f7'], ['Kxf7', 'd1f3'],
  ]);
  await walk('D4 deep Caro-Kann branch: 7...c5 8.d5 / 7...Nbd7 8.Bd3 (via the book)', 'white', false, [
    [null, 'e2e4'], ['c6', 'd2d4'], ['d5', 'b1d2'], ['dxe4', 'd2e4'], ['Nf6', 'e4g5'], ['h6', 'g5f7'], ['Kxf7', 'g1f3'],
    ['c5', 'd4d5'],
  ]);
  await walk('D5 deep branch: 7...Nbd7 8.Bd3', 'white', false, [
    [null, 'e2e4'], ['c6', 'd2d4'], ['d5', 'b1d2'], ['dxe4', 'd2e4'], ['Nf6', 'e4g5'], ['h6', 'g5f7'], ['Kxf7', 'g1f3'],
    ['Nbd7', 'f1d3'],
  ]);

  // ---------- Black must NOT be steered into the gambit by the added positions.
  // The position is reached move by move from the start (like a real game) so the
  // extension knows the castling rights; a position dropped in mid-game has none,
  // would never match a book key, and would make this test pass for the wrong reason.
  async function reach(s, sans, flipped) {
    let fen = START;
    s.setPosition(fen, null, { flipped, bottomTurn: !flipped });
    await sleep(250);
    for (const san of sans) {
      const pos = SF.parseFen(fen);
      const mv = SF.moveFromSan(pos, san);
      fen = SF.toFen(SF.applyMove(pos, mv));
      const turn = SF.parseFen(fen).turn;
      const bottomColor = flipped ? 'b' : 'w';
      s.setPosition(fen, mv.uci, { flipped, bottomTurn: turn === bottomColor });
      await sleep(200);
    }
    return fen;
  }
  for (const [label, sans] of [
    ['D6b Black is NOT shown the queen-losing 9...Qxc4 as a "book" move', 'e4 c6 d4 d5 Nd2 dxe4 Nxe4 Nf6 Ng5 h6 Nxf7 Kxf7 Nf3 c5 d5 Qxd5 Bc4'],
    ['D6c Black is not given a "book" move right after 6.Nxf7', 'e4 c6 d4 d5 Nd2 dxe4 Nxe4 Nf6 Ng5 h6 Nxf7'],
  ]) {
    const s = createStack({ settings: { color: 'black', on: true }, realEngine: false, engineSpeed: 100, alienPriority: true });
    const fen = await reach(s, sans.split(' '), true);
    await sleep(900);
    check(label, /BEST|thinking/.test(s.status()) && !/BOOK PATH/.test(s.status()), s.status());
    s.cleanup();
  }
  // 5.Ng5: the base book already lists one Black reply there (5...Nbd7, unchanged by
  // this work). What must NOT happen is the new 5...h6 gambit-accepting entry being
  // offered as the book move.
  {
    const s = createStack({ settings: { color: 'black', on: true }, realEngine: false, engineSpeed: 100, alienPriority: true });
    await reach(s, 'e4 c6 d4 d5 Nd2 dxe4 Nxe4 Nf6 Ng5'.split(' '), true);
    await sleep(900);
    check('D6 Black facing 5.Ng5 is not told "book" 5...h6 (base behaviour unchanged)', !/BOOK PATH h7→h6/.test(s.status()) && /BOOK PATH b8→d7|BEST|thinking/.test(s.status()), s.status());
    s.cleanup();
  }
  // Positive control for the helper: the same route for White must still produce a book move.
  {
    const s = createStack({ settings: { color: 'white', on: true }, realEngine: false, engineSpeed: 100, alienPriority: true });
    await reach(s, 'e4 c6 d4 d5 Nd2 dxe4 Nxe4 Nf6 Ng5 h6 Nxf7 Kxf7'.split(' '), false);
    const ok = await waitFor(() => /BOOK PATH g1→f3/.test(s.status()), 3000);
    check('D6d (control) reached move by move, White is told 7.Nf3 from the book', ok, s.status());
    s.cleanup();
  }
  // ---------- a non-gambit reply must not force the book either
  {
    const s = createStack({ settings: { color: 'white', on: true }, realEngine: false, engineSpeed: 100, alienPriority: true });
    const { fens, ucis } = play(['e4', 'e5']);
    s.setPosition(fens[1], ucis[1], { flipped: false, bottomTurn: true });
    await sleep(900);
    check('D7 after 1.e4 e5 (several equal book moves) the engine decides', /BEST|thinking/.test(s.status()) && !/BOOK PATH/.test(s.status()), s.status());
    s.cleanup();
  }
  // ---------- the priority can be switched off in one place
  {
    const src = fs.readFileSync(path.join(PROJ, 'content.js'), 'utf8');
    check('D8 priority switch constant ALIEN_PRIORITY exists', /const ALIEN_PRIORITY = 'cfs';/.test(src));
  }

  const failed = summary();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
