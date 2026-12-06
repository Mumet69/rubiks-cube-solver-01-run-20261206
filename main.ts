// Rubik's Cube solver — fresh Kociemba two-phase implementation (round 2).
// Node 22, stdlib only. Deterministic: fixed node budgets, no clock, no randomness.
// One program answers 10 cubes; each solution is a shortest-found two-phase
// solution over 3 U/D axes x {cube, inverse cube}.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const DEBUG = false;

// ---------------------------------------------------------------- cubie model
// Move tables come from the competition spec (generator/subject/cube.mjs):
// faces U,R,F,D,L,B; a move is face*3+power (0 quarter, 1 half, 2 counter).
const FACES = 'URFDLB';
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// A cube is {cp, co, ep, eo}; mul(A, B) is "apply A, then B" (cubejs convention:
// new cp[to] = A.cp[B.cp[to]]).
function mul(A, B) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = A.cp[B.cp[i]]; co[i] = (A.co[B.cp[i]] + B.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = A.ep[B.ep[i]]; eo[i] = (A.eo[B.ep[i]] + B.eo[i]) % 2; }
  return { cp, co, ep, eo };
}
const IDENTITY = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
const MOVE = [];
for (let f = 0; f < 6; f++) {
  let cur = IDENTITY;
  for (let p = 0; p < 3; p++) { cur = mul(cur, BASIC[f]); MOVE[f * 3 + p] = cur; }
}
function invCube(X) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let p = 0; p < 8; p++) { const to = X.cp[p]; cp[to] = p; co[to] = (3 - X.co[p]) % 3; }
  for (let p = 0; p < 12; p++) { const to = X.ep[p]; ep[to] = p; eo[to] = X.eo[p]; }
  return { cp, co, ep, eo };
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
function applyMoves(c, moves) {
  let cur = c;
  for (const m of moves) cur = mul(cur, MOVE[m]);
  return cur;
}

// ------------------------------------------------------- facelet parsing (spec)
const fidx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)], [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)], [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)], [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)], [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)], [fidx('U', 4), fidx('L', 2)], [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)], [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)], [fidx('F', 4), fidx('L', 6)], [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// ------------------------------------------------------------- coordinate coding
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729];
function Cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return Math.round(r);
}
function twistOf(co) { let t = 0; for (let i = 0; i < 7; i++) t += co[i] * POW3[6 - i]; return t; }
function flipOf(eo) { let v = 0; for (let i = 0; i < 11; i++) v = (v << 1) | eo[i]; return v; }
function sliceOf(ep) {
  // Positions of the 4 slice edges (FR,FL,BL,BR), reflected (11 - pos) so the
  // solved state (slice edges at positions 8..11) has coordinate 0.
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(11 - i);
  pos.sort((a, b) => a - b);
  return Cnk(pos[0], 1) + Cnk(pos[1], 2) + Cnk(pos[2], 3) + Cnk(pos[3], 4);
}
function permIdx(p) {
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) { let c = 0; for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++; idx += c * FACT[n - 1 - i]; }
  return idx;
}
function idxToPerm(idx, n, out) {
  let used = 0;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    let d = (idx / f) | 0;
    idx -= d * f;
    let v = -1;
    for (let k = 0; k < n; k++) { if (!(used & (1 << k))) { if (d === 0) { v = k; break; } d--; } }
    out[i] = v;
    used |= (1 << v);
  }
}
function cpIdxOf(cp) { return permIdx(cp); }
function epIdxOf(ep) { return permIdx(ep.slice(0, 8)); }
function spIdxOf(ep) { return permIdx([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8]); }
function slicePositions(idx) {
  const q = new Array(4);
  let rem = idx;
  for (let k = 3; k >= 0; k--) { let p = k; while (Cnk(p + 1, k + 1) <= rem) p++; q[k] = p; rem -= Cnk(p, k + 1); }
  // Reflect back: real positions, ascending.
  return [11 - q[3], 11 - q[2], 11 - q[1], 11 - q[0]];
}

// ------------------------------------------------------- move + pruning tables
// Phase 1: twist (2187), flip (2048), slice (495) with all 18 moves.
const TW = new Int16Array(2187 * 18);
const FL = new Int16Array(2048 * 18);
const SL = new Int16Array(495 * 18);
for (let t = 0; t < 2187; t++) {
  const co = new Array(8).fill(0);
  let rem = t, sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = (rem / POW3[6 - i]) | 0; rem %= POW3[6 - i]; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co, ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  for (let m = 0; m < 18; m++) TW[t * 18 + m] = twistOf(mul(c, MOVE[m]).co);
}
for (let v = 0; v < 2048; v++) {
  const eo = new Array(12).fill(0);
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = (v >> (10 - i)) & 1; s += eo[i]; }
  eo[11] = s % 2;
  const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo };
  for (let m = 0; m < 18; m++) FL[v * 18 + m] = flipOf(mul(c, MOVE[m]).eo);
}
for (let s = 0; s < 495; s++) {
  const pos = slicePositions(s);
  const ep = new Array(12);
  let ui = 0, si = 0;
  for (let i = 0; i < 12; i++) { if (si < 4 && pos[si] === i) { ep[i] = 8 + si; si++; } else { ep[i] = ui; ui++; } }
  const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep, eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  for (let m = 0; m < 18; m++) SL[s * 18 + m] = sliceOf(mul(c, MOVE[m]).ep);
}
// Phase 2 moves: U,U2,U',D,D2,D',R2,L2,F2,B2 (indices into MOVE, faces U,R,F,D,L,B).
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2FACE = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5];
const CPM = new Int32Array(40320 * 10);
const EPM = new Int32Array(40320 * 10);
const SPM = new Int32Array(24 * 10);
{
  const p = new Array(8), p2 = new Array(8);
  for (let idx = 0; idx < 40320; idx++) {
    idxToPerm(idx, 8, p);
    for (let j = 0; j < 10; j++) {
      const M = MOVE[P2[j]];
      for (let to = 0; to < 8; to++) p2[to] = p[M.cp[to]];
      CPM[idx * 10 + j] = permIdx(p2);
    }
  }
  const q = new Array(8), q2 = new Array(8);
  for (let idx = 0; idx < 40320; idx++) {
    idxToPerm(idx, 8, q);
    for (let j = 0; j < 10; j++) {
      const M = MOVE[P2[j]];
      for (let to = 0; to < 8; to++) q2[to] = q[M.ep[to]];
      EPM[idx * 10 + j] = permIdx(q2);
    }
  }
  const r = new Array(4), r2 = new Array(4);
  for (let idx = 0; idx < 24; idx++) {
    idxToPerm(idx, 4, r);
    for (let j = 0; j < 10; j++) {
      const M = MOVE[P2[j]];
      for (let to = 0; to < 4; to++) r2[to] = r[M.ep[8 + to] - 8];
      SPM[idx * 10 + j] = permIdx(r2);
    }
  }
}
function bfsDepth(n, table, nMoves) {
  const d = new Int8Array(n);
  d.fill(-1);
  d[0] = 0;
  const q = new Int32Array(n);
  q[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const s = q[head++];
    const nd = d[s] + 1;
    for (let m = 0; m < nMoves; m++) {
      const t = table[s * nMoves + m];
      if (d[t] < 0) { d[t] = nd; q[tail++] = t; }
    }
  }
  return d;
}
const TD = bfsDepth(2187, TW, 18);
const FD = bfsDepth(2048, FL, 18);
const SD = bfsDepth(495, SL, 18);
const CPD = bfsDepth(40320, CPM, 10);
const EPD = bfsDepth(40320, EPM, 10);
const SPD = bfsDepth(24, SPM, 10);
// Combined phase-1 pruning tables: (twist, slice) and (flip, slice). The
// single-coordinate maxima (6/7/5) are far too weak a lower bound — the
// phase-1 DFS needs millions of nodes to reach depth 12 with them. The
// combined tables (diameter ~10) make the search tractable.
function bfsPair(nA, nB, tabA, tabB, nMoves) {
  const n = nA * nB;
  const d = new Int8Array(n);
  d.fill(-1);
  d[0] = 0;
  const q = new Int32Array(n);
  q[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const st = q[head++];
    const a = (st / nB) | 0, b = st % nB;
    const nd = d[st] + 1;
    for (let m = 0; m < nMoves; m++) {
      const nst = tabA[a * nMoves + m] * nB + tabB[b * nMoves + m];
      if (d[nst] < 0) { d[nst] = nd; q[tail++] = nst; }
    }
  }
  return d;
}
const TS = bfsPair(2187, 495, TW, SL, 18);
const FS = bfsPair(2048, 495, FL, SL, 18);
// Combined phase-2 pruning tables: (corner perm, slice perm) and (edge perm,
// slice perm). The single-coordinate maxima (13/8/4) badly underestimate the
// phase-2 depth (often 13-14 vs a bound of 7), which makes phase-2 IDA*
// explore millions of nodes per call.
const CPS = bfsPair(40320, 24, CPM, SPM, 10);
const EPS = bfsPair(40320, 24, EPM, SPM, 10);
// ------------------------------------------------------------------- search
// Budgets are fixed node counts (never the clock), so runs are deterministic.
const P1_NODE_LIMIT = 30000000; // phase-1 DFS nodes per variant
const P2_CALL_LIMIT = 500000; // phase-2 DFS nodes per phase-1 solution
const P2_TOTAL_LIMIT = 10000000; // phase-2 DFS nodes per variant
const P1_SOL_CAP = 3000; // phase-1 solutions handled per variant
const P2_MAX = 18; // phase-2 depth cap
const STOP_AT = 15; // stop a cube once a solution this short is found

let best = 99; // best total length in the current variant
let bestMoves = null;
let startCube = null;
let p1Nodes = 0, p1Sols = 0, p1Stop = false;
let p2Nodes = 0, p2Total = 0, p2Stop = false;
const p1Moves = [];

function dfs2(cp, ep, sp, depth, maxD, prevFace, moves) {
  if (p2Stop) return false;
  p2Nodes++;
  p2Total++;
  if (p2Nodes > P2_CALL_LIMIT || p2Total > P2_TOTAL_LIMIT) { p2Stop = true; return false; }
  if (cp === 0 && ep === 0 && sp === 0) return true;
  if (depth >= maxD) return false;
  if (depth + Math.max(CPS[cp * 24 + sp], EPS[ep * 24 + sp]) > maxD) return false;
  for (let j = 0; j < 10; j++) {
    const face = P2FACE[j];
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === ((prevFace + 3) % 6) && face < prevFace) continue;
    moves.push(j);
    if (dfs2(CPM[cp * 10 + j], EPM[ep * 10 + j], SPM[sp * 10 + j], depth + 1, maxD, face, moves)) return true;
    moves.pop();
    if (p2Stop) return false;
  }
  return false;
}

function handleP1(d1) {
  if (p1Sols >= P1_SOL_CAP) { p1Stop = true; return; }
  if (p2Total > P2_TOTAL_LIMIT) { p1Stop = true; return; }
  p1Sols++;
  let c = startCube;
  for (let i = 0; i < p1Moves.length; i++) c = mul(c, MOVE[p1Moves[i]]);
  const cp = cpIdxOf(c.cp), ep = epIdxOf(c.ep), sp = spIdxOf(c.ep);
  const h2 = Math.max(CPS[cp * 24 + sp], EPS[ep * 24 + sp]);
  if (d1 + h2 >= best) return;
  if (h2 === 0) { best = d1; bestMoves = p1Moves.slice(); return; }
  const limit = Math.min(P2_MAX, best - d1 - 1);
  const p2 = [];
  p2Nodes = 0; p2Stop = false;
  for (let d = h2; d <= limit; d++) {
    if (p2Stop) return;
    if (dfs2(cp, ep, sp, 0, d, -1, p2)) {
      const total = d1 + p2.length;
      if (total < best) { best = total; bestMoves = p1Moves.concat(p2.map((j) => P2[j])); }
      return;
    }
  }
}

function dfs1(t, f, s, depth, maxD, prevFace) {
  if (p1Stop) return;
  if (++p1Nodes > P1_NODE_LIMIT) { p1Stop = true; return; }
  if (depth === maxD) {
    if (t === 0 && f === 0 && s === 0) handleP1(depth);
    return;
  }
  if (depth + Math.max(TS[t * 495 + s], FS[f * 495 + s]) > maxD) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === ((prevFace + 3) % 6) && face < prevFace) continue;
    p1Moves.push(m);
    dfs1(TW[t * 18 + m], FL[f * 18 + m], SL[s * 18 + m], depth + 1, maxD, face);
    p1Moves.pop();
    if (p1Stop) return;
  }
}

// Two-phase search on cube V; cap is an upper bound on the total length worth
// beating (the best already found for this cube). Returns move indices or null.
function twoPhase(V, cap) {
  startCube = V;
  best = cap;
  bestMoves = null;
  p1Nodes = 0; p1Sols = 0; p1Stop = false;
  p2Nodes = 0; p2Total = 0; p2Stop = false;
  const t0 = twistOf(V.co), f0 = flipOf(V.eo), s0 = sliceOf(V.ep);
  const h1 = Math.max(TS[t0 * 495 + s0], FS[f0 * 495 + s0]);
  for (let d1 = h1; d1 <= 12; d1++) {
    if (p1Stop || best <= STOP_AT) break;
    p1Moves.length = 0;
    dfs1(t0, f0, s0, 0, d1, -1);
  }
  return bestMoves;
}

// ------------------------------------------------------- whole-cube rotations
// A: 90 deg clockwise about the U axis (seen from U). B: about the R axis
// (seen from R). C: about the F axis (seen from F). Face ids U=0,R=1,F=2,D=3,L=4,B=5.
const ROT_A = { cp: [3, 0, 1, 2, 7, 4, 5, 6], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 7, 4, 5, 6, 11, 8, 9, 10], eo: [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1] };
const ROT_B = { cp: [4, 5, 1, 0, 7, 6, 2, 3], co: [2, 1, 2, 1, 1, 2, 1, 2], ep: [8, 5, 9, 1, 11, 7, 10, 3, 4, 6, 2, 0], eo: [0, 1, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0] };
const ROT_C = { cp: [1, 5, 6, 2, 0, 4, 7, 3], co: [1, 2, 1, 2, 2, 1, 2, 1], ep: [2, 9, 6, 10, 0, 8, 4, 11, 1, 5, 7, 3], eo: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1] };
const ROT_C_INV = invCube(ROT_C);
const AMAP = [0, 2, 4, 3, 5, 1]; // face image under A
const BMAP = [5, 1, 0, 3, 4, 2]; // face image under B
const CMAP_INV = [4, 0, 2, 1, 3, 5]; // face image under C^{-1}
// A solution of the conjugated cube V = rho^{-1} C rho maps back through
// rho^{-1}'s face map (rho^{-1} m_f rho = m_{rho(f)}, so rho m' rho^{-1}
// relabels by rho^{-1}): for rho = B that is B^{-1}'s map, for rho = C^{-1}
// it is C's map.
const BMAP_INV = [2, 1, 3, 5, 4, 0]; // face image under B^{-1}
const CMAP = [1, 3, 2, 4, 0, 5]; // face image under C
// Only 3 axes matter (rotations about an axis leave the two-phase minimum
// unchanged): identity (U/D), B (F/B), C^{-1} (R/L). Each tried on the cube
// and on its inverse.
const VARIANTS = [
  { rho: IDENTITY, fmap: [0, 1, 2, 3, 4, 5], inv: false },
  { rho: IDENTITY, fmap: [0, 1, 2, 3, 4, 5], inv: true },
  { rho: ROT_B, fmap: BMAP_INV, inv: false },
  { rho: ROT_B, fmap: BMAP_INV, inv: true },
  { rho: ROT_C_INV, fmap: CMAP, inv: false },
  { rho: ROT_C_INV, fmap: CMAP, inv: true },
];

function invertMoves(ms) {
  const out = new Array(ms.length);
  for (let i = 0; i < ms.length; i++) {
    const m = ms[ms.length - 1 - i];
    out[i] = ((m / 3) | 0) * 3 + (m % 3 === 0 ? 2 : m % 3 === 2 ? 0 : 1);
  }
  return out;
}
function moveName(m) { return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3]; }

function solveCube(C) {
  let bestOverall = 99, bestOverallMoves = null;
  for (const v of VARIANTS) {
    let V = mul(mul(invCube(v.rho), C), v.rho);
    if (v.inv) V = invCube(V);
    const sol = twoPhase(V, bestOverall);
    if (sol && sol.length < bestOverall) {
      let out = sol;
      if (v.inv) out = invertMoves(out);
      out = out.map((m) => v.fmap[(m / 3) | 0] * 3 + (m % 3));
      // Safety: never accept a mapped solution that does not solve the cube.
      if (isSolved(applyMoves(C, out))) { bestOverall = out.length; bestOverallMoves = out; }
    }
    if (bestOverall <= STOP_AT) break;
  }
  return bestOverallMoves;
}

// ---------------------------------------------------------------------- main
function main() {
  const inRoot = process.argv[2] || process.env.MAKEFUN_INPUT_DIR || '/input';
  const outRoot = process.argv[3] || process.env.MAKEFUN_OUTPUT_DIR || '/output';
  for (let k = 1; k <= 10; k++) {
    const id = 'i' + String(k).padStart(3, '0');
    const s = readFileSync(join(inRoot, id, 'cube.txt'), 'utf8').trim();
    const C = fromFacelets(s);
    const moves = C ? solveCube(C) : null;
    const text = moves ? moves.map(moveName).join(' ') : '';
    mkdirSync(join(outRoot, id), { recursive: true });
    writeFileSync(join(outRoot, id, 'solution.txt'), text, 'utf8');
  }
}

main();