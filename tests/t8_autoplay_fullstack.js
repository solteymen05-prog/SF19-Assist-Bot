const { createStack } = require('./fullstack');
const { sleep, waitFor, check, summary } = require('./harness');

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const AUTO_FEN = 'rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 3';

(async () => {
  const s = createStack({ settings: { color: 'white' }, realEngine: false, engineSpeed: 15 });
  const C = s.chess;

  // Verify Auto Play is opt-in and does not submit a move while disabled.
  s.setPosition(START, null, { bottomTurn: true });
  await waitFor(() => /BEST/.test(s.status()), 3000);
  const buttons = s.doc.created.filter((e) => e.tag === 'button');
  const autoButton = buttons[2];
  check('A0 Auto Play control is present and OFF by default', !!(autoButton && /Auto Play: OFF/.test(autoButton.textContent)), autoButton && autoButton.textContent);
  check('A0b disabled Auto Play never submits engine suggestions', s.doc.eventLog.length === 0, s.doc.eventLog.length);

  // Move to a new, uncached position and enable Auto Play before its analysis.
  // Board is flipped (Black at the bottom), White to move => the TOP clock runs.
  s.setPosition(AUTO_FEN, 'd7d5', { bottomTurn: false, flipped: true });
  let liveHadInput = false;
  const autoWatch = setInterval(() => {
    if (/LIVE /.test(s.status()) && s.doc.eventLog.length) liveHadInput = true;
  }, 5);
  if (autoButton && autoButton.listeners.click) autoButton.listeners.click();
  const ready = await waitFor(() =>
    /AUTO SENT/.test(s.status()) && s.doc.eventLog.filter((e) => e.type === 'click').length >= 2,
    6000);
  clearInterval(autoWatch);
  const status = s.status();
  console.log('  [A0] autoplay result:', status, '| events:', s.doc.eventLog.length);
  const match = /AUTO SENT ([a-h][1-8])→([a-h][1-8])(=[QRBN])?/.exec(status);
  const move = match ? match[1] + match[2] + (match[3] ? match[3][1].toLowerCase() : '') : null;
  const down = s.doc.eventLog.filter((e) => e.type === 'pointerdown');
  const from = move ? { x: (7 - (move.charCodeAt(0) - 97) + 0.5) * 100, y: (Number(move[1]) - 0.5) * 100 } : null;
  const to = move ? { x: (7 - (move.charCodeAt(2) - 97) + 0.5) * 100, y: (Number(move[3]) - 0.5) * 100 } : null;

  check('A1 only final BEST is submitted as the move', ready && !!move && /AUTO SENT/.test(status), status);
  check('A2 provisional LIVE updates are never submitted', !liveHadInput, { liveHadInput, status });
  check('A3 source and destination are correct on a flipped board',
    down.length >= 2 && down[0].x === from.x && down[0].y === from.y && down[1].x === to.x && down[1].y === to.y,
    { move, down: down.slice(0, 2).map((e) => [e.x, e.y]) });
  const clickCount = s.doc.eventLog.filter((e) => e.type === 'click').length;
  await sleep(300);
  check('A4 one position is not submitted more than once', s.doc.eventLog.filter((e) => e.type === 'click').length === clickCount);
  check('A5 the UI reflects the enabled Auto Play state', autoButton && /Auto Play: ON/.test(autoButton.textContent));
  check('A6 a new uncached Auto Play position uses the 30 ms ultra-fast engine budget', s.log.cmds.includes('go movetime 30'), s.log.cmds.filter((x) => x.startsWith('go movetime')));

  const clicksBeforeOpponent = s.doc.eventLog.filter((e) => e.type === 'click').length;
  const opponentFen = C.applyUci(AUTO_FEN, move);
  // Simulate a transient animation frame / intermediate DOM placement. This
  // must not be treated as proof that the submitted move failed.
  const alternateMove = C.legalMoves(C.parseFen(AUTO_FEN)).map((m) => m.uci).find((m) => m !== move);
  const transientFen = C.applyUci(AUTO_FEN, alternateMove);
  s.setPosition(transientFen, alternateMove, { bottomTurn: true, flipped: true });
  await sleep(120);
  check('A7a transient/intermediate board frames do not prematurely reject a move', !/AUTO NOT CONFIRMED/.test(s.status()), s.status());
  // Preserve the correct visible pieces but simulate incomplete/stale page FEN
  // metadata (castling rights). The board placement still proves the move.
  const metadataMismatchFen = opponentFen.split(/\s+/);
  metadataMismatchFen[2] = '-';
  metadataMismatchFen[3] = '-';
  s.setPageFen(metadataMismatchFen.join(' '));
  s.setPosition(opponentFen, move, { bottomTurn: true, flipped: true });
  const confirmed = await waitFor(() => /AUTO OK/.test(s.status()), 2500);
  check('A7 expected piece placement confirms even when page FEN metadata is stale', confirmed, s.status());
  await sleep(500);
  check('A8 move confirmation stays visible while opponent ponder is running', /AUTO OK/.test(s.status()), s.status());
  check('A9 no automatic move is sent when it is the opponent’s turn', s.doc.eventLog.filter((e) => e.type === 'click').length === clicksBeforeOpponent);
  check('A10 Auto Play flag is carried into opponent ponder', s.log.cmds.includes('go movetime 100'), s.log.cmds.filter((x) => x.startsWith('go movetime')));
  check('A11 Auto Play opponent ponder uses the compact 75 ms child budget', s.log.cmds.includes('go movetime 75'), s.log.cmds.filter((x) => x.startsWith('go movetime')));

  const failures = summary();
  s.cleanup();
  process.exit(failures || !move ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
