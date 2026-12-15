#!/usr/bin/env node
/**
 * Adds the Alien Gambit (Caro-Kann, French and Scandinavian versions) to
 * openings.json and marks the preferred White path ("pri").
 *
 *   node tools/build_alien_book.js            (rewrites openings.json in place)
 *
 * Idempotent: running it again produces the same file. Every move of every line
 * is replayed with the extension's own move generator; an illegal or ambiguous
 * SAN aborts the build, so a typo can never reach the book.
 *
 * Entry format (keys are "placement turn castling ep"):
 *   { eco, name }                 normal opening entry (unchanged from the base book)
 *   { eco, name, alien: 1 }       position added by this script
 *   { ..., pri: "cfs" }           the move that led here is the PREFERRED White
 *                                 move. Letters = lines: c Caro-Kann, f French,
 *                                 s Scandinavian (content.js ALIEN_PRIORITY).
 *
 * Sources of the lines (cross-checked, all replayed here):
 *   chess.com/openings/Caro-Kann-Defense-Alien-Gambit
 *   chessreps.com/openings/alien-gambit  (named variations, French + Scandinavian)
 *   lichess.org games tagged "B15 Caro-Kann Defense: Alien Gambit" (7...Be6, 7...Kg8, 7...Qd5)
 */
const fs = require('fs');
const path = require('path');
const SF = require(path.join(__dirname, '..', 'chesslib.js'));

const FILE = path.join(__dirname, '..', 'openings.json');
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const key = (fen) => fen.trim().split(/\s+/).slice(0, 4).join(' ');

const C = 'Caro-Kann Defense: Alien Gambit';
const F = 'French Defense: Alien Gambit';
const S = 'Scandinavian Defense: Alien Gambit';

// A token starting with "~" is a White move that is NOT preferred (transposition
// or sideline); it is still added to the book so the position gets a name.
// (No line currently needs it; kept so sidelines can be added safely.)
const split = (s) => s.split(/\s+/);
const CPRE = 'e4 c6 d4 d5 Nd2 dxe4 Nxe4 Nf6 Ng5 h6 Nxf7 Kxf7 Nf3';
const FPRE = 'e4 e6 d4 d5 Nd2 dxe4 Nxe4 Nf6 Ng5 h6 Nxf7 Kxf7 Nf3';
const SPRE = 'e4 d5 Nc3 dxe4 Nxe4 Bf5 Ng5 h6 Nxf7 Kxf7 Qf3';

// names: { ply: name }  (a name applies from its ply until the next named ply of the line)
const caroCommon = {
  10: C + ', 5...h6',
  12: C + ', 6...Kxf7',
  13: C + ', 7.Nf3',
};
// 1.e4 d5 2.Nc3 is not part of the base book, so its first plies need names too.
const scandiEarly = {
  3: 'Scandinavian Defense: 2.Nc3 (Alien Gambit line)',
  4: 'Scandinavian Defense: 2.Nc3 dxe4 (Alien Gambit line)',
  5: 'Scandinavian Defense: 2.Nc3 dxe4 3.Nxe4 (Alien Gambit line)',
  6: 'Scandinavian Defense: 3...Bf5 (Alien Gambit line)',
};
const LINES = [
  { g: 'c', moves: CPRE, names: caroCommon },
  { g: 'c', moves: CPRE + ' c5 d5 Qxd5 Bc4 Qxc4 Ne5+ Ke8 Nxc4',
    names: { ...caroCommon, 14: C + ', 7...c5', 15: C + ', Counterstrike (7...c5 8.d5)' } },
  { g: 'c', moves: CPRE + ' c5 d5 Bf5 g4 Nxg4 Nh4 Qd7 Rg1 h5 Qf3 g6 Nxg6 Kxg6 h3',
    names: { ...caroCommon, 14: C + ', 7...c5', 15: C + ', Counterstrike (7...c5 8.d5)' } },
  { g: 'c', moves: CPRE + ' Bf5 Ne5+ Kg8 Bc4+ e6 g4 Be4 g5 Bxh1 Bxe6+ Kh7 g6#',
    names: { ...caroCommon, 14: C + ', 7...Bf5', 15: C + ', 7...Bf5 8.Ne5+' } },
  { g: 'c', moves: CPRE + ' Bg4 Ne5+ Kg8 Bc4+ e6 Nxg4',
    names: { ...caroCommon, 14: C + ', 7...Bg4', 15: C + ', 7...Bg4 8.Ne5+' } },
  { g: 'c', moves: CPRE + ' Nbd7 Bd3 e6 O-O Bd6 Re1 Re8 Ne5+ Bxe5 dxe5 Nd5 Qh5+ Kg8 Bxh6',
    names: { ...caroCommon, 14: C + ', 7...Nbd7', 15: C + ', Main Attack (7...Nbd7 8.Bd3)' } },
  { g: 'c', moves: CPRE + ' Qd5 Bc4 Qxc4 Ne5+ Ke8 Nxc4',
    names: { ...caroCommon, 14: C + ', 7...Qd5', 15: C + ', 7...Qd5 8.Bc4' } },
  { g: 'c', moves: CPRE + ' Be6 Ne5+ Kg8 Bd3',
    names: { ...caroCommon, 14: C + ', 7...Be6', 15: C + ', 7...Be6 8.Ne5+' } },
  { g: 'c', moves: CPRE + ' Kg8 Bd3',
    names: { ...caroCommon, 14: C + ', 7...Kg8', 15: C + ', 7...Kg8 8.Bd3' } },
  { g: 'c', moves: CPRE + ' e6',
    names: { ...caroCommon, 14: C + ', 7...e6' } },

  { g: 'f', moves: FPRE + ' Bd6 Bd3 Nc6 O-O Rf8 Re1 Kg8 c3 Re8 Ne5 Bxe5 dxe5 Nd5 Qh5',
    names: { 9: F + ', 5.Ng5', 10: F + ', 5...h6', 12: F + ', 6...Kxf7', 13: F + ', 7.Nf3',
             14: F + ', 7...Bd6', 15: F + ', 7...Bd6 8.Bd3' } },

  { g: 's', moves: SPRE + ' e6 g4 Kg6 gxf5+ exf5 Bd3',
    names: { ...scandiEarly, 7: S + ', 4.Ng5', 8: S + ', 4...h6', 10: S + ', 5...Kxf7', 11: S + ', 6.Qf3',
             12: S + ', 6...e6' } },
  { g: 's', moves: SPRE + ' g6 g4 Qd7 gxf5 gxf5 Bc4+',
    names: { ...scandiEarly, 7: S + ', 4.Ng5', 8: S + ', 4...h6', 10: S + ', 5...Kxf7', 11: S + ', 6.Qf3',
             12: S + ', 6...g6' } },
];

// The base book has no ECO family for 1.e4 d5 2.Nc3, so Scandinavian lines are forced to B01.
const ECO_FORCE = { s: 'B01' };
const ECO0 = { c: 'B10', f: 'C00', s: 'B01' }; // Caro-Kann, French, Scandinavian
for (const l of LINES) l.eco0 = ECO0[l.g];

const book = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const assigned = new Map(); // key -> {eco,name} chosen by this build (first line wins)
const priMap = new Map();   // key -> Set of group letters
const report = [];
let checkmates = 0;

for (const line of LINES) {
  const toks = split(line.moves);
  let fen = START;
  let lastEco = line.eco0; // ECO of the family until the base book supplies a closer one
  let lastName = null;
  for (let i = 0; i < toks.length; i++) {
    let tok = toks[i];
    const preferred = !tok.startsWith('~');
    if (!preferred) tok = tok.slice(1);
    const pos = SF.parseFen(fen);
    const mv = SF.moveFromSan(pos, tok);
    if (!mv) throw new Error(`illegal/ambiguous SAN "${tok}" at ply ${i + 1} in: ${line.moves}`);
    const isWhiteMove = pos.turn === 'w';
    if (isWhiteMove !== (i % 2 === 0)) throw new Error('side mismatch at ply ' + (i + 1));
    // The token must match the generated SAN exactly, including the check ("+")
    // and mate ("#") suffix, so a typo or a wrong annotation aborts the build.
    const next = SF.applyMove(pos, mv);
    const canonical = SF.sanForMove(pos, mv);
    if (canonical !== tok) throw new Error(`SAN "${tok}" should be written "${canonical}" (ply ${i + 1}) in: ${line.moves}`);
    if (tok.endsWith('#')) checkmates++;
    fen = SF.toFen(next);
    const k = key(fen);
    const ply = i + 1;

    if (line.names[ply]) lastName = line.names[ply];
    const existing = book[k];
    const wasBase = existing && !existing.alien;
    if (wasBase) {
      lastEco = existing.eco || lastEco;
    } else if (!assigned.has(k)) {
      if (!lastName) throw new Error(`no name for ply ${ply} of: ${line.moves}`);
      assigned.set(k, { eco: ECO_FORCE[line.g] || lastEco, name: lastName });
    } else {
      lastEco = assigned.get(k).eco;
    }
    if (isWhiteMove && preferred) {
      if (!priMap.has(k)) priMap.set(k, new Set());
      priMap.get(k).add(line.g);
    }
  }
}

// Plies 1-8 of every line are shared with ordinary theory and exist in the base
// book; only genuinely new positions are added.
let added = 0, flagged = 0;
for (const [k, v] of assigned) {
  const had = !!book[k];
  book[k] = { eco: v.eco, name: v.name, alien: 1 };
  if (!had) added++;
}
for (const [k, set] of priMap) {
  const letters = ['c', 'f', 's'].filter((c) => set.has(c)).join('');
  if (!book[k]) throw new Error('internal: flagged position missing ' + k);
  book[k].pri = letters;
  flagged++;
}
fs.writeFileSync(FILE, JSON.stringify(book));
console.log(JSON.stringify({ lines: LINES.length, newPositions: added, priorityPositions: flagged, checkmatesVerified: checkmates, totalEntries: Object.keys(book).length }));
