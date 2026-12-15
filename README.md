# SF19 Assist Bot

**Manifest V3 chess-position analysis extension powered by Stockfish 19 Lite (WebAssembly).**

SF19 Assist is a Chromium browser extension for reading visible chess positions on supported Chess.com and Lichess pages, validating available move history, and presenting one engine suggestion. The project also includes an optional Auto Play Best Move feature.

> **Fair-play notice:** This is an engine-assistance tool. Do not use engine analysis, move suggestions, or automated moves in rated, competitive, tournament, puzzle, or other environments where outside assistance or automation is prohibited. Always follow the rules of the platform and event. Synthetic browser input may be rejected by a website.

## Project overview

SF19 combines a browser integration layer, a Manifest V3 background service worker, an offscreen Stockfish host, a chess-rules library, and an opening-position database. Its main engineering goal is not merely to display a move, but to ensure that the move belongs to the currently visible and validated position.

### Main capabilities

- Stockfish 19 Lite compiled to WebAssembly and controlled through UCI.
- Manifest V3 architecture with a background service worker and offscreen engine document.
- Chess.com and Lichess page integration.
- Visible-board selection and conservative turn/orientation detection.
- Move-history replay and validation against the requested FEN.
- Position-aware caching and opponent-turn pondering.
- A single displayed candidate move.
- Clear separation between provisional engine output and completed results.
- Optional Auto Play Best Move with final-result gating, duplicate-submission protection, and board confirmation.
- Opening-name lookup and book-path display.
- Regression tests for move legality, history integrity, message ordering, engine lifecycle, and automatic-play behavior.

## Architecture

```text
Chess.com / Lichess
       |
       v
content.js  <---->  background.js (Manifest V3 service worker)
                         |
                         v
                    offscreen.html
                         |
                         v
                     offscreen.js
                         |
                         v
                Stockfish 19 Lite WASM

chesslib.js  -> move generation, legality and history validation
openings.json -> opening-position/name data and derived book paths
tests/        -> unit, integration and regression harnesses
tools/        -> reproducible opening-data builder
```

### Component responsibilities

| Component | Responsibility |
| --- | --- |
| `manifest.json` | Manifest V3 permissions, host access, scripts, resources and CSP. |
| `content.js` | Visible-board discovery, page observation, position extraction, UI, request coordination and optional board interaction. |
| `background.js` | Service-worker routing and ordered communication with the offscreen engine host. |
| `offscreen.html` / `offscreen.js` | Engine lifecycle, UCI communication, search cancellation, pondering and result/cache management. |
| `chesslib.js` | Move generation and validation for positions, histories and opening paths. |
| `openings.json` | Opening-position/name records. |
| `engine/` | Matching Stockfish Lite JavaScript wrapper and WASM binary. |
| `tests/` | Unit, full-stack, memory, real-engine and regression tests. |
| `tools/` | Reproducible data-generation utilities. |

## Position integrity and result semantics

A board snapshot is not a complete game record. When a page exposes move history, SF19 replays and validates the supplied moves and compares the resulting position with the requested FEN. If the history does not reach that position, it must not be silently trusted; the extension falls back to FEN-only analysis. That fallback can analyse the current board, but cannot recover repetition information from moves that occurred before the known FEN.

| Label | Meaning |
| --- | --- |
| `LIVE` | Provisional search update. It may change as the engine continues. |
| `BEST` | Completed engine result for the configured search budget. |
| `BOOK PATH` | A continuation derived from opening-position data, not an engine-ranked best move. |
| `AUTO OK` | The submitted move was confirmed against the observed post-move board. |
| `AUTO UNVERIFIED` | The board appears to have advanced, but the exact submitted move cannot be confirmed from available evidence. |
| `AUTO NOT CONFIRMED` | The expected board transition was not observed within the confirmation window. This does not alone identify whether the site rejected input or the page reader missed an update. |

## Engine and performance

The bundled engine is **Stockfish 19 Lite**, not the full Stockfish 19 build. The Lite build is smaller and substantially weaker than the full engine. The JavaScript wrapper and matching WASM binary must remain paired in the `engine/` directory.

SF19 uses caching and opponent-turn pondering to reduce response time when a likely reply was anticipated. A cache hit can be very fast; an unanticipated position still requires a fresh search. Short automatic-mode search budgets prioritize latency over depth and can result in weaker moves. Actual speed varies by device, CPU load, browser scheduling, position complexity and cache state. No universal latency guarantee is made.

## Auto Play Best Move

Auto Play is optional and is intended to start **OFF**. Its safeguards are designed to:

1. Require a completed `BEST` result rather than a provisional `LIVE` update.
2. Check that the position is still current and that the side to move is known.
3. Avoid submitting the same move repeatedly.
4. Map board coordinates with respect to board orientation.
5. Observe the board after submission and report confirmed, unverified or not-confirmed status.

These safeguards reduce accidental stale actions; they cannot guarantee compatibility with every future website update. Browser-generated events are synthetic input, and a site may ignore or change its handling of them. Use this feature only in explicitly permitted environments, such as local testing or analysis workflows where automation is allowed.

## Opening database

The opening database is an opening-position/name lookup, not a complete repertoire or an engine evaluation table.

The v2.12.0 package adds sourced Alien Gambit lines in the Caro-Kann, French and Scandinavian families. The associated build script replays each supplied SAN line with the project's chess rules library and checks generated notation. It does not invent unpublished variations. Priority is applied only where the implementation can identify an unambiguous continuation. Added gambit positions are not used to steer Black into the gambit.

The presence of a line in the database is not a claim that it is objectively sound. In particular, the audit notes that correct defence can leave the gambit objectively dubious.

## Installation

### Desktop Chromium browsers

1. Download the project archive and extract it to a new folder.
2. Open `chrome://extensions` (or the equivalent extensions page in your Chromium browser).
3. Enable **Developer mode**.
4. Select **Load unpacked** and choose the extracted folder containing `manifest.json`.
5. Open or refresh a supported chess page.

For an update, remove or disable the older unpacked copy and load the new folder. Keep the engine JavaScript and WASM files together.

### Android

Android browser support varies. Use a browser that explicitly supports Chromium extensions and follow its own ZIP/unpacked-extension installation flow. Identical behavior across Android browsers is not guaranteed.

## Project structure

```text
.
├── manifest.json
├── background.js
├── content.js
├── chesslib.js
├── offscreen.html
├── offscreen.js
├── openings.json
├── engine/
│   ├── stockfish-19-lite-single.js
│   └── stockfish-19-lite-single.wasm
├── tests/
│   ├── harness.js
│   ├── t1_perft.js
│   ├── t2_offscreen_fake.js
│   ├── t3_offscreen_real.js
│   ├── t4_fullstack.js
│   ├── t5_memory.js
│   ├── t6_background_order.js
│   ├── t7_book_path_real.js
│   ├── t8_autoplay_fullstack.js
│   ├── t9_fast_autoplay_real.js
│   ├── t10_regressions_v211.js
│   ├── t11_background_engine_resilience.js
│   ├── t12_regressions_v212.js
│   └── t13_alien_gambit_book.js
└── tools/
    └── build_alien_book.js
```

## Tests

The test scripts target **Node.js 18+** and should be run from the extracted project root:

```bash
node tests/t1_perft.js
node tests/book_stats.js
node tests/t2_offscreen_fake.js
node tests/t3_offscreen_real.js
node tests/t4_fullstack.js
node --expose-gc tests/t5_memory.js
node tests/t6_background_order.js
node tests/t7_book_path_real.js
node tests/t8_autoplay_fullstack.js
node tests/t9_fast_autoplay_real.js
node tests/t10_regressions_v211.js
node tests/t11_background_engine_resilience.js
node tests/t12_regressions_v212.js
node tests/t13_alien_gambit_book.js
```

The v2.12.0 audit reports the t1-t13 suite passing in its local test environment. This is not equivalent to live-site certification: current Chess.com and Lichess DOM/input behavior still requires manual verification. See `tests/README-tests.txt` for the test inventory.

## Known limitations

- Stockfish 19 Lite is weaker than full Stockfish 19.
- Short search budgets trade move quality for response speed.
- Pondering is opportunistic; an unpredicted move requires fresh analysis.
- Earlier repetition history cannot be reconstructed when a game is opened mid-position and the page exposes no move list.
- FEN metadata, clocks, turn indicators and board orientation may be incomplete or contradictory; uncertain states should be withheld rather than guessed.
- Website DOM structures, animation timing, promotion controls and synthetic-input behavior can change.
- Automated fixtures cannot guarantee that every live browser session will behave identically.
- No engine move, response time or automated interaction is guaranteed to be perfect.

## Version history

### v2.12.0 — Alien Gambit opening-book update
- Added sourced Caro-Kann, French and Scandinavian Alien Gambit lines.
- Added 106 opening positions and 63 priority marks without removing the original entries.
- Added a deterministic builder and SAN replay validation.
- Added regression coverage for priority selection, ambiguous paths and Black-side behavior.
- Auto Play continues to bypass book-path shortcuts and requires a final engine result.

### v2.11.0 — Reliability and history fixes
- Fixed quiet-move cache identity by deriving halfmove clock from validated history.
- Corrected side-to-move detection when board orientation and selected colour differ.
- Reissued pending requests after service-worker reconnection.
- Added exponential retry backoff and obsolete-request filtering.
- Ensured Auto Play starts OFF after reload.
- Improved stale content-script cleanup, figurine parsing and offscreen listener readiness.

### v2.10.0 — Auto Play confirmation
- Avoided treating transient animation frames as immediate move failures.
- Confirmed expected piece placement and used validated move history where available.
- Added a longer confirmation grace period and distinct status states.

### v2.9.0 — Fast Auto Play
- Reduced automatic-mode search budgets and board polling interval.
- Preserved legal-move and current-position checks.
- Documented the speed-versus-strength trade-off.

### v2.8.0 — Auto Play integration
- Added optional Auto Play Best Move.
- Added final-result gating, orientation-aware square mapping and duplicate-submission prevention.

### v2.7.0 — Position integrity
- Validated move history against the requested FEN.
- Added malformed-FEN rejection and history-sensitive cache keys.
- Distinguished provisional LIVE from completed BEST.
- Improved visible-board selection, stale-position handling and message ordering.

## License and third-party notices

The repository includes a GPL-3.0 license. The bundled Stockfish engine and its WebAssembly build are third-party components; retain their notices and comply with the applicable license terms when redistributing the project or derivatives. Verify the exact obligations for the specific bundled engine build before publishing modified binaries.

## Bug reports

Please include the SF19 version, browser and version, supported site, Auto Play state, exact status text, reproducible steps, and relevant console errors with personal information removed. Do not post account credentials or private game links.

Repository: https://github.com/solteymen05-prog/SF19-Assist-Bot
