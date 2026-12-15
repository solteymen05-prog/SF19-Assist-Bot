# Architecture Notes

## Runtime flow

```text
Chess.com / Lichess page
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
```

## Responsibilities

- `manifest.json`: Manifest V3 permissions, host matches, service worker, content scripts, web-accessible resources and CSP.
- `content.js`: visible-board discovery, page observation, position and turn extraction, overlay UI, request coordination and optional board interaction/confirmation.
- `background.js`: service-worker routing and ordered communication with the offscreen engine host.
- `offscreen.js`: UCI engine lifecycle, search, cancellation, pondering, cache management and result delivery.
- `chesslib.js`: move generation and validation for histories, positions and book paths.
- `openings.json`: opening position/name records and the v2.12.0 Alien Gambit additions.
- `engine/`: matching Stockfish 19 Lite JavaScript wrapper and WASM binary.
- `tests/`: unit, integration, memory, real-engine and regression harnesses.
- `tools/build_alien_book.js`: deterministic construction and validation of sourced Alien Gambit entries.

## Position integrity

A board snapshot is not a complete game record. Supplied move history is replayed and checked against the requested FEN. A mismatch must not be silently trusted. FEN-only fallback can analyse the current board, but cannot restore repetition history from before that FEN.

Cache identity must preserve all state that can affect a result. In particular, the halfmove clock and move-history context cannot be discarded simply because piece placement is identical.

## Result lifecycle

Streaming engine updates are provisional and labelled LIVE. BEST is reserved for the completed result. Auto Play must not submit a provisional update. Results associated with obsolete positions must be ignored.

## Auto Play boundaries

Auto Play starts disabled. Before submitting, the extension checks that the position remains current, the side to move is known, and the result is final and legal. Duplicate submissions are prevented. After interaction, the visible board is observed to distinguish confirmed, unverified and not-confirmed outcomes.

These checks reduce accidental stale actions but cannot guarantee compatibility with every future website DOM or synthetic-input policy. Auto Play should only be used where automation is permitted.

## Performance model

Pondering and caching can reduce latency when the opponent's reply was anticipated. A cache miss requires fresh search. Short budgets reduce latency but also reduce analysis depth and may weaken move quality. No fixed response time is guaranteed across devices.
