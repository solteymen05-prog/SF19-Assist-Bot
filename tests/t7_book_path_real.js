// Isolated real-engine test for the black-side, unambiguous opening continuation.
const { createStack } = require('./fullstack');
const { sleep, waitFor, check, summary } = require('./harness');

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const BARNES = 'rnbqkbnr/pppppppp/8/8/8/5P2/PPPPP1PP/RNBQKBNR b KQkq - 0 1';

(async () => {
  const s = createStack({ settings: { on: true, color: 'black' } });
  s.setPosition(START, null, { flipped: true, bottomTurn: false });
  await sleep(1700);
  s.setPosition(BARNES, 'f2f3', { flipped: true, bottomTurn: true });
  const t = Date.now();
  await waitFor(() => /BOOK PATH/.test(s.status()), 8000);
  const dt = Date.now() - t;
  check('B1 opening continuation is labelled BOOK PATH, not engine BEST', /BOOK PATH e7→e5/.test(s.status()), s.status());
  check('B2 opening continuation appears without a fresh engine search (<2 s)', dt < 2000, dt);
  const goAtBook = s.log.goCount;
  await sleep(1200);
  check('B3 a book continuation does not launch a background search', s.log.goCount === goAtBook && s.log.outstanding === 0, { go: s.log.goCount, at: goAtBook });
  check('B4 only one move is highlighted', s.overlaySquares() === 2, s.overlaySquares());
  const failures = summary();
  s.cleanup();
  process.exitCode = (failures || s.log.violations.length) ? 1 : 0;
})();
