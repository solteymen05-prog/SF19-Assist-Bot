const { createOffscreen, sleep, waitFor, check, summary } = require('./harness');

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

(async () => {
  const o = createOffscreen({ real: true });
  const C = o.chess;
  await waitFor(() => o.log.cmds.includes('isready'), 12000);

  const cases = [
    { fen: START, command: 'position startpos' },
    (() => {
      const moves = ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4'];
      let fen = START;
      for (const move of moves) fen = C.applyUci(fen, move);
      return { fen, command: 'position startpos moves ' + moves.join(' ') };
    })(),
    (() => {
      const moves = ['d2d4', 'g8f6', 'c2c4', 'e7e6', 'b1c3', 'f8b4', 'e2e3', 'e8g8'];
      let fen = START;
      for (const move of moves) fen = C.applyUci(fen, move);
      return { fen, command: 'position startpos moves ' + moves.join(' ') };
    })(),
  ];
  const results = [];
  let elapsedTotal = 0;
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    const id = i + 1;
    const start = Date.now();
    o.send({ type: 'analyze', id, fen: c.fen, positionCmd: c.command,
      autoPlay: true, sourcePortId: 'fast-auto' });
    const received = await waitFor(
      () => o.replies.some((r) => r.type === 'best' && r.id === id), 4000, 2,
    );
    const elapsed = Date.now() - start;
    elapsedTotal += elapsed;
    const result = o.replies.find((r) => r.type === 'best' && r.id === id);
    results.push({ ...c, result, elapsed });
    check('F' + (i + 1) + ' real engine returns a legal fast move for position ' + (i + 1),
      received && result && C.applyUci(c.fen, result.move) !== null, { result, elapsed });
    check('F' + (i + 4) + ' position ' + (i + 1) + ' uses the 30 ms search cap',
      o.log.cmds.slice().includes('go movetime 30'), o.log.cmds.filter((x) => x.startsWith('go ')));
    check('F' + (i + 7) + ' position ' + (i + 1) + ' returns within 1.5 seconds',
      received && elapsed < 1500, { elapsed, depth: result && result.lines?.[0]?.depth });
  }
  console.log('  warm-engine Auto Play wall times:', results.map((r) => r.elapsed + ' ms').join(', '));
  const finalCase = results[results.length - 1];
  const finalResult = finalCase && finalCase.result;
  if (finalResult && finalResult.move && C.applyUci(finalCase.fen, finalResult.move)) {
    const after = C.applyUci(finalCase.fen, finalResult.move);
    o.send({
      type: 'ponder', id: 4, fen: after,
      positionCmd: finalCase.command.includes(' moves ')
        ? finalCase.command + ' ' + finalResult.move
        : finalCase.command + ' moves ' + finalResult.move,
      autoPlay: true, sourcePortId: 'fast-auto',
    });
    const ponderDone = await waitFor(() => {
      const rows = o.replies.filter((r) => r.type === 'ponder-status' && r.id === 4);
      return rows.length && rows[rows.length - 1].done === rows[rows.length - 1].total && rows[rows.length - 1].total > 0;
    }, 8000, 5);
    const ponderCommands = o.log.cmds.filter((c) => c.startsWith('go movetime '));
    check('F10 Auto Play ponder uses a 100 ms root search', ponderCommands.includes('go movetime 100'), ponderCommands);
    check('F11 Auto Play ponder uses 75 ms child searches', ponderCommands.includes('go movetime 75'), ponderCommands);
    check('F12 compact ponder search completes its candidate replies', ponderDone,
      o.replies.filter((r) => r.type === 'ponder-status' && r.id === 4).slice(-1)[0]);
  } else {
    check('F10-F12 ponder tests skipped because no valid final move was returned', false);
  }

  await sleep(30);
  const failures = summary();
  o.cleanup();
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
