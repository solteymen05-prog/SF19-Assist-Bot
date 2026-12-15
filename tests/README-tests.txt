Tests for SF19 Assist 2.11.0 (+ t12 for the post-2.11.0 fixes) (Node 18+; not part of the extension).
Run from this folder:
  node t1_perft.js              chesslib: perft vs published counts, applyUci, position key
  node book_stats.js            book key compatibility + derived book-move statistics
  node t2_offscreen_fake.js     scripted-engine tests: cache clock/history, stale work, preemption, ponder
  node t3_offscreen_real.js     real Stockfish 19 Lite engine: legal move, ponder cache and response timing
  node t4_fullstack.js          content + background + offscreen integration on a fake Chess.com DOM
  node --expose-gc t5_memory.js heap growth over 3000 requests
  node t6_background_order.js  per-port message ordering, spoof resistance, port cleanup
  node t7_book_path_real.js     real-engine integration for the opening continuation label
  node t8_autoplay_fullstack.js Auto Play opt-in, BEST-only gating, coordinates, duplicate / turn checks, transient-frame and FEN-metadata confirmation

NOT covered: a real Chrome/Chromium run, live Chess.com / Lichess DOM changes,
real-world Lichess board orientation edge cases, and browser-specific worker/WASM
behaviour. The fake DOM tests verify extension logic, not third-party website stability.

  node t9_fast_autoplay_real.js  real Stockfish ultra-fast Auto Play across three positions + compact ponder budgets

  node t10_regressions_v211.js  v2.11.0 regressions: quiet-reply cache hit, Auto Play never restored, positional clocks, link-drop recovery, error back-off, orphan shutdown, figurine SAN
  node t11_background_engine_resilience.js  offscreen creation race, delivery retry, engine that never boots

  node t12_regressions_v212.js  post-2.11.0 fixes: cache quality gating, routing-field / sender validation, lazy offscreen creation + idle close, dead-port handling in content.js
                                (run a single section with: node t12_regressions_v212.js 1|2|3|4)

  node t13_alien_gambit_book.js  Alien Gambit book: data integrity, no position with two preferred moves (whole book tree walked), BOOK PATH through every line, Black not steered
                                 (createStack option { alienPriority: true } enables the priority; other tests run with it off so engine-at-start tests keep their meaning)
