# Changelog

This changelog summarizes the release history documented in the SF19 Assist v2.12.0 project package.

## [2.12.0] - 2026-12-13
### Added
- Sourced Alien Gambit opening lines for Caro-Kann, French and Scandinavian families.
- 106 opening positions and 63 priority marks.
- Deterministic book builder and SAN replay validation.
- Regression coverage for priority selection, ambiguous continuations and Black-side behavior.
### Changed
- White's book path can prefer a sourced Alien Gambit continuation when unambiguous.
- Auto Play continues to bypass book shortcuts and requires the engine's completed BEST result.
### Validation
- The v2.12.0 audit reports tests t1-t13 passing in the local test environment.
- Live Chess.com and Lichess page behavior is not certified by these tests.

## [2.11.0] - 2026-12-12
### Fixed
- Quiet-move cache-key mismatch from inconsistent halfmove-clock handling.
- Side-to-move detection when selected colour and board orientation differ.
- Pending requests after service-worker recycling.
- Repeated engine retries through exponential backoff.
- Auto Play unexpectedly restoring ON after reload.
- Stale content-script UI after extension reload.
- Figurine move parsing and offscreen listener startup race.
### Improved
- Idle page sampling while Auto Play is OFF.
- Engine failure and request lifecycle resilience.

## [2.10.0] - 2026-12-06
- Fixed false Auto Play confirmation failures during board animation.
- Reduced reliance on incomplete FEN metadata for confirmation.
- Added distinct confirmed, unverified and not-confirmed statuses.

## [2.9.0] - 2026-12-06
- Reduced automatic-mode search budget and board polling interval.
- Preserved move legality and current-position checks.

## [2.8.0] - 2026-12-06
- Added optional Auto Play Best Move.
- Added final-result gating, orientation-aware square mapping and duplicate-submission prevention.

## [2.7.0] - 2026-12-06
- Added move-history/FEN consistency validation.
- Added malformed-FEN rejection and history-sensitive cache keys.
- Distinguished provisional LIVE output from completed BEST output.
- Improved hidden-board, stale-position and background message-order handling.
