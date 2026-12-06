// Rubik's Cube solver — Kociemba two-phase, written from scratch.
// One program answers 10 cubes (facelet strings, Kociemba order) with short
// move sequences in the half-turn metric. Deterministic: every budget is a
// fixed node count, never the wall clock, so two runs write identical bytes.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

// ---- tuning (fixed work budgets, deterministic) ----
const NODES_PER_CUBE = 8000000; // phase-1 + phase-2 search nodes per cube
const MAXSOLS = 500;            // phase-1 solutions collected per depth
const MAXD1 = 13;               // deepest phase-1 search
const MAXD2 = 14;               // deepest phase-2 search (deeper ones are
                                // rarely worth it: they make long totals)
const P1_CAP_PER_DEPTH = 1500000; // nodes one phase-1 depth may consume
const P2_CAP_PER_CALL = 50000;    // nodes one phase-2 search may consume

// ---- cube model: cubie form, as the competition defines the moves ----
// Faces U R F D L B. Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7),
// edges UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
const FACES = 'URFDLB';
// The six clockwise face turns: [cp, co, ep, eo] (cubejs convention:
// applying a move m to a cube c gives cp[to] = c.cp[m.cp[to]], etc.)
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of each face

function applyBasic(cp, co, ep, eo, b) {
  const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
  for (let i = 0; i < 8; i++) { ncp[i] = cp[b.cp[i]]; nco[i] = (co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { nep[i] = ep[b.ep[i]]; neo[i] = (eo[b.ep[i]] + b.eo[i]) % 2; }
  return [ncp, nco, nep, neo];
}
// The 18 moves: move m = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
const MV = [];
for (let f = 0; f < 6; f++) {
  let cp = [0, 1, 2, 3, 4, 5, 6, 7], co = [0, 0, 0, 0, 0, 0, 0, 0];
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let p = 0; p < 3; p++) {
    [cp, co, ep, eo] = applyBasic(cp, co, ep, eo, BASIC[f]);
    MV.push({ cp: cp.slice(), co: co.slice(), ep: ep.slice(), eo: eo.slice() });
  }
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const invMove = (m) => { const f = (m / 3) | 0, p = m % 3; return f * 3 + (p === 1 ? 1 : 2 - p); };
const invertMoves = (ms) => ms.slice().reverse().map(invMove);

function applyMoves(c, moves) {
  let cp = c.cp.slice(), co = c.co.slice(), ep = c.ep.slice(), eo = c.eo.slice();
  for (const m of moves) {
    const mv = MV[m];
    const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
    for (let i = 0; i < 8; i++) { ncp[i] = cp[mv.cp[i]]; nco[i] = (co[mv.cp[i]] + mv.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { nep[i] = ep[mv.ep[i]]; neo[i] = (eo[mv.ep[i]] + mv.eo[i]) % 2; }
    cp = ncp; co = nco; ep = nep; eo = neo;
  }
  return { cp, co, ep, eo };
}
function invertCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}

// ---- facelet string <-> cubie form (Kociemba order U R F D L B) ----
const CF = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
            [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EF = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
            [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CC = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EC = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CF[i][ori]] !== 'U' && s[CF[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c1 = s[CF[i][(ori + 1) % 3]], c2 = s[CF[i][(ori + 2) % 3]];
    const j = CC.findIndex((cc) => cc[0] === s[CF[i][ori]] && cc[1] === c1 && cc[2] === c2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EF[i][0]], b = s[EF[i][1]];
    let j = EC.findIndex((ec) => ec[0] === a && ec[1] === b), o = 0;
    if (j < 0) { j = EC.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); ep[i] = j; eo[i] = o;
  }
  const c = { cp, co, ep, eo };
  return toFacelets(c) === s ? c : null;
}
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CF[i][(n + c.co[i]) % 3]] = CC[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EF[i][(n + c.eo[i]) % 2]] = EC[c.ep[i]][n];
  return out.join('');
}

// ---- coordinates ----
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729];
function permEncode(a) {
  let idx = 0; const n = a.length;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permDecode(idx, n) {
  const a = new Array(n), avail = [];
  for (let j = 0; j < n; j++) avail.push(j);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i], c = (idx / f) | 0;
    idx -= c * f; a[i] = avail.splice(c, 1)[0];
  }
  return a;
}
const twistIdx = (co) => { let t = 0; for (let i = 0; i < 7; i++) t += co[i] * POW3[i]; return t; };
const flipIdx = (eo) => { let f = 0; for (let i = 0; i < 11; i++) f += eo[i] << i; return f; };
// Slice coordinate: which 4 of the 12 edge positions hold slice edges (FR FL BL BR).
const SLICE_MASK_TO_IDX = new Int16Array(4096).fill(-1);
const SLICE_IDX_TO_MASK = new Uint16Array(495);
{
  // Index 0 must be the solved state: slice edges (FR FL BL BR) in the
  // slice positions, mask bits 8..11 set.
  const masks = [];
  for (let m = 0; m < 4096; m++) {
    let pc = 0; for (let b = 0; b < 12; b++) if (m & (1 << b)) pc++;
    if (pc === 4) masks.push(m);
  }
  masks.sort((a, b) => (a === 3840 ? -1 : b === 3840 ? 1 : a - b));
  masks.forEach((m, k) => { SLICE_MASK_TO_IDX[m] = k; SLICE_IDX_TO_MASK[k] = m; });
}
const sliceIdx = (ep) => {
  let mask = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) mask |= 1 << i;
  return SLICE_MASK_TO_IDX[mask];
};

// ---- move tables over coordinates (built once, deterministically) ----
let TW, FL, SL, CPM, EPM, SPM;       // move tables
let TWP, FLP, SLP, CPP, EPP, SPP;   // pruning tables (exact BFS distances)
let FSP, TSP, TFP;                   // combined phase-1 pruning tables
let CPSP, EPSP;                      // combined phase-2 pruning tables
const P2M = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // phase-2 moves: U U2 U' D D2 D' R2 L2 F2 B2

function buildTables() {
  TW = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = new Array(8); let s = 0;
    for (let i = 0; i < 7; i++) { co[i] = ((t / POW3[i]) | 0) % 3; s += co[i]; }
    co[7] = (3 - (s % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const mv = MV[m]; let nt = 0;
      for (let i = 0; i < 7; i++) nt += ((co[mv.cp[i]] + mv.co[i]) % 3) * POW3[i];
      TW[t * 18 + m] = nt;
    }
  }
  FL = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const eo = new Array(12); let s = 0;
    for (let i = 0; i < 11; i++) { eo[i] = (f >> i) & 1; s += eo[i]; }
    eo[11] = s % 2;
    for (let m = 0; m < 18; m++) {
      const mv = MV[m]; let nf = 0;
      for (let i = 0; i < 11; i++) nf += ((eo[mv.ep[i]] + mv.eo[i]) % 2) << i;
      FL[f * 18 + m] = nf;
    }
  }
  SL = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const mask = SLICE_IDX_TO_MASK[s];
    for (let m = 0; m < 18; m++) {
      const mv = MV[m]; let nm = 0;
      for (let i = 0; i < 12; i++) if (mask & (1 << mv.ep[i])) nm |= 1 << i;
      SL[s * 18 + m] = SLICE_MASK_TO_IDX[nm];
    }
  }
  CPM = new Uint16Array(40320 * 10);
  EPM = new Uint16Array(40320 * 10);
  SPM = new Uint8Array(24 * 10);
  for (let c = 0; c < 40320; c++) {
    const cp = permDecode(c, 8), ep = permDecode(c, 8);
    for (let k = 0; k < 10; k++) {
      const mv = MV[P2M[k]];
      const nc = new Array(8), ne = new Array(8);
      for (let i = 0; i < 8; i++) { nc[i] = cp[mv.cp[i]]; ne[i] = ep[mv.ep[i]]; }
      CPM[c * 10 + k] = permEncode(nc);
      EPM[c * 10 + k] = permEncode(ne);
    }
  }
  for (let s = 0; s < 24; s++) {
    const sp = permDecode(s, 4);
    for (let k = 0; k < 10; k++) {
      const mv = MV[P2M[k]];
      const ns = new Array(4);
      for (let j = 0; j < 4; j++) ns[j] = sp[mv.ep[8 + j] - 8];
      SPM[s * 10 + k] = permEncode(ns);
    }
  }
  const bfs = (n, nMoves, table) => {
    const d = new Int8Array(n).fill(-1); d[0] = 0;
    const q = [0]; let head = 0;
    while (head < q.length) {
      const cur = q[head++], cd = d[cur];
      for (let k = 0; k < nMoves; k++) {
        const nxt = table[cur * nMoves + k];
        if (d[nxt] < 0) { d[nxt] = cd + 1; q.push(nxt); }
      }
    }
    return d;
  };
  TWP = bfs(2187, 18, TW);
  FLP = bfs(2048, 18, FL);
  SLP = bfs(495, 18, SL);
  CPP = bfs(40320, 10, CPM);
  EPP = bfs(40320, 10, EPM);
  SPP = bfs(24, 10, SPM);
  // Combined phase-1 pruning tables: the joint distance to fix two
  // coordinates at once is a far tighter lower bound than the max of the
  // single ones, which is what makes deep phase-1 searches affordable.
  // States compose from the single move tables, so no table is stored.
  const bfsCombined = (nA, nB, tableA, tableB) => {
    const n = nA * nB;
    const d = new Int8Array(n).fill(-1); d[0] = 0;
    const q = new Uint32Array(n); let head = 0, tail = 0;
    q[tail++] = 0;
    while (head < tail) {
      const cur = q[head++];
      const a = (cur / nB) | 0, b = cur % nB, cd = d[cur];
      const baseA = a * 18, baseB = b * 18;
      for (let m = 0; m < 18; m++) {
        const nxt = tableA[baseA + m] * nB + tableB[baseB + m];
        if (d[nxt] < 0) { d[nxt] = cd + 1; q[tail++] = nxt; }
      }
    }
    return d;
  };
  FSP = bfsCombined(2048, 495, FL, SL);
  TSP = bfsCombined(2187, 495, TW, SL);
  TFP = bfsCombined(2187, 2048, TW, FL);
  // Combined phase-2 pruning tables: the joint distance to fix the corner
  // (or edge) permutation together with the slice permutation is a far
  // tighter bound than the single tables, so hopeless phase-1 solutions
  // are filtered without ever running a phase-2 search on them.
  const bfsCombined10 = (nA, nB, tableA, tableB) => {
    const n = nA * nB;
    const d = new Int8Array(n).fill(-1); d[0] = 0;
    const q = new Uint32Array(n); let head = 0, tail = 0;
    q[tail++] = 0;
    while (head < tail) {
      const cur = q[head++];
      const a = (cur / nB) | 0, b = cur % nB, cd = d[cur];
      const baseA = a * 10, baseB = b * 10;
      for (let k = 0; k < 10; k++) {
        const nxt = tableA[baseA + k] * nB + tableB[baseB + k];
        if (d[nxt] < 0) { d[nxt] = cd + 1; q[tail++] = nxt; }
      }
    }
    return d;
  };
  CPSP = bfsCombined10(40320, 24, CPM, SPM);
  EPSP = bfsCombined10(40320, 24, EPM, SPM);
}

// Phase-2 heuristic: the strongest available lower bound on the moves
// still needed inside G1.
function h2(cp, ep, sp) {
  let h = CPP[cp];
  if (EPP[ep] > h) h = EPP[ep];
  if (SPP[sp] > h) h = SPP[sp];
  const cs = CPSP[cp * 24 + sp]; if (cs > h) h = cs;
  const es = EPSP[ep * 24 + sp]; if (es > h) h = es;
  return h;
}

// Phase-1 heuristic: the strongest available lower bound on the moves
// still needed to reach G1.
function h1(tw, fl, sl) {
  let h = TWP[tw];
  if (FLP[fl] > h) h = FLP[fl];
  if (SLP[sl] > h) h = SLP[sl];
  const fs = FSP[fl * 495 + sl]; if (fs > h) h = fs;
  const ts = TSP[tw * 495 + sl]; if (ts > h) h = ts;
  const tf = TFP[tw * 2048 + fl]; if (tf > h) h = tf;
  return h;
}

// ---- phase 1: IDA* search to G1 (oriented cube, slice edges in place) ----
// Collects up to maxSols distinct phase-1 move sequences of length <= maxDepth.
// Move pruning: never the same face twice in a row; on one axis the faces
// must appear in canonical order (U before D, R before L, F before B),
// because opposite-face moves commute, so any other order has a shorter form.
function phase1Search(tw, fl, sl, maxDepth, maxSols, budget, cap, out, seen) {
  const path = new Array(maxDepth);
  // One move-order buffer per recursion level: a single shared buffer would
  // be clobbered by deeper calls while the parent still iterates it.
  const orderByDepth = [];
  for (let i = 0; i <= maxDepth; i++) orderByDepth.push(new Array(18));
  let used = 0, stopped = false;
  (function dfs(tw, fl, sl, depth, lastFace) {
    if (stopped || out.length >= maxSols || used >= cap) return;
    if (budget.n-- <= 0) { stopped = true; return; }
    used++;
    const h = h1(tw, fl, sl);
    if (h > depth) return;
    if (h === 0) {
      const sol = path.slice(0, maxDepth - depth), key = sol.join(',');
      if (!seen.has(key)) { seen.add(key); out.push(sol); }
      return;
    }
    if (depth === 0) return;
    // Order the allowed moves by the child's heuristic (best first, ties by
    // move number, so the order is deterministic): the search then dives
    // toward G1 instead of wandering the whole tree in fixed move order.
    const order = orderByDepth[depth];
    let n = 0;
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0;
      if (f === lastFace) continue;
      if (lastFace >= 0 && OPP[f] === lastFace && f < lastFace) continue;
      const ntw = TW[tw * 18 + m], nfl = FL[fl * 18 + m], nsl = SL[sl * 18 + m];
      const nh = h1(ntw, nfl, nsl);
      if (nh > depth - 1) continue;
      order[n++] = (nh << 5) | m;
    }
    for (let i = 1; i < n; i++) {
      const v = order[i]; let j = i - 1;
      while (j >= 0 && order[j] > v) { order[j + 1] = order[j]; j--; }
      order[j + 1] = v;
    }
    for (let i = 0; i < n; i++) {
      const m = order[i] & 31;
      path[maxDepth - depth] = m;
      dfs(TW[tw * 18 + m], FL[fl * 18 + m], SL[sl * 18 + m], depth - 1, (m / 3) | 0);
      if (stopped || out.length >= maxSols || used >= cap) return;
    }
  })(tw, fl, sl, maxDepth, -1);
  return stopped;
}

// ---- phase 2: IDA* inside G1 (only U/D any power, R/L/F/B half turns) ----
// Iterative deepening returns the shortest phase-2 sequence within maxDepth.
function phase2Search(cp, ep, sp, maxDepth, budget, cap) {
  let used = 0;
  for (let d = 0; d <= maxDepth; d++) {
    if (h2(cp, ep, sp) > d) continue;
    const path = new Array(d);
    const orderByDepth = [];
    for (let i = 0; i <= d; i++) orderByDepth.push(new Array(10));
    let found = null, stopped = false;
    (function dfs(cp, ep, sp, depth, lastFace) {
      if (found || stopped || used >= cap) return;
      if (budget.n-- <= 0) { stopped = true; return; }
      used++;
      const h = h2(cp, ep, sp);
      if (h > depth) return;
      if (h === 0) { found = path.slice(0, path.length - depth); return; }
      if (depth === 0) return;
      const order = orderByDepth[depth];
      let n = 0;
      for (let k = 0; k < 10; k++) {
        const m = P2M[k], f = (m / 3) | 0;
        if (f === lastFace) continue;
        if (lastFace >= 0 && OPP[f] === lastFace && f < lastFace) continue;
        const ncp = CPM[cp * 10 + k], nep = EPM[ep * 10 + k], nsp = SPM[sp * 10 + k];
        const nh = h2(ncp, nep, nsp);
        if (nh > depth - 1) continue;
        order[n++] = (nh << 4) | k;
      }
      for (let i = 1; i < n; i++) {
        const v = order[i]; let j = i - 1;
        while (j >= 0 && order[j] > v) { order[j + 1] = order[j]; j--; }
        order[j + 1] = v;
      }
      for (let i = 0; i < n; i++) {
        const k = order[i] & 15;
        path[path.length - depth] = P2M[k];
        dfs(CPM[cp * 10 + k], EPM[ep * 10 + k], SPM[sp * 10 + k], depth - 1, (P2M[k] / 3) | 0);
        if (found || stopped || used >= cap) return;
      }
    })(cp, ep, sp, d, -1);
    if (found) return found;
    if (stopped || used >= cap) return null;
  }
  return null;
}

// Canonicalize a move sequence: within each maximal run of moves on one
// axis the moves commute, so the quarter-turns per face add up (mod 4).
// This shortens what the two phases produce across their boundary (e.g. a
// phase-1 ending U followed by a phase-2 starting U2 becomes one U').
function canonicalize(ms) {
  const out = [];
  let i = 0;
  while (i < ms.length) {
    const axis = ((ms[i] / 3) | 0) % 3;
    let j = i;
    while (j < ms.length && (((ms[j] / 3) | 0) % 3) === axis) j++;
    const byFace = new Map();
    for (let k = i; k < j; k++) {
      const f = (ms[k] / 3) | 0, p = ms[k] % 3;
      const q = p === 0 ? 1 : p === 1 ? 2 : 3;
      byFace.set(f, ((byFace.get(f) || 0) + q) % 4);
    }
    const faces = [...byFace.keys()].sort((a, b) => a - b);
    for (const f of faces) {
      const q = byFace.get(f);
      if (q !== 0) out.push(f * 3 + (q === 1 ? 0 : q === 2 ? 1 : 2));
    }
    i = j;
  }
  return out;
}

// ---- driver: solve one cube, keeping the shortest solution found ----
function solveOne(cube, nodeCap, maxD2) {
  let best = null, bestLen = 99;
  // Solving the inverse position often yields a shorter sequence: a solution
  // U of the inverse, inverted, solves the cube itself. Each variant gets
  // its own half of the node budget, so the first variant cannot starve
  // the second: the best solutions often come from the inverse.
  const variants = [cube, invertCube(cube)];
  for (let vi = 0; vi < 2; vi++) {
    const budget = { n: Math.floor(nodeCap / 2) };
    const v = variants[vi];
    const tw0 = twistIdx(v.co), fl0 = flipIdx(v.eo), sl0 = sliceIdx(v.ep);
    const h1v = h1(tw0, fl0, sl0);
    const seen = new Set();
    for (let d1 = h1v; d1 <= MAXD1 && budget.n > 0; d1++) {
      if (d1 >= bestLen || bestLen <= 15) break;
      const sols = [];
      phase1Search(tw0, fl0, sl0, d1, MAXSOLS, budget, P1_CAP_PER_DEPTH, sols, seen);
      // Try every phase-1 solution found at this depth: a later one may
      // give a much shorter total, so never stop the loop early here.
      // Most promising first (shortest phase-1 + lowest phase-2 bound).
      const cands = [];
      for (const s1 of sols) {
        if (budget.n <= 0) break;
        const c = applyMoves(v, s1);
        const cp = permEncode(c.cp);
        const ep = permEncode(c.ep.slice(0, 8));
        const sp = permEncode(c.ep.slice(8).map((e) => e - 8));
        const h2v = h2(cp, ep, sp);
        if (s1.length + h2v >= bestLen) continue;
        cands.push({ s1, cp, ep, sp, h2: h2v });
      }
      cands.sort((a, b) => (a.s1.length + a.h2) - (b.s1.length + b.h2));
      for (const { s1, cp, ep, sp } of cands) {
        if (budget.n <= 0) break;
        const s2 = phase2Search(cp, ep, sp, Math.min(bestLen - 1 - s1.length, maxD2), budget, P2_CAP_PER_CALL);
        if (s2) {
          const full = s1.concat(s2);
          const cand = canonicalize(vi === 0 ? full : invertMoves(full));
          if (cand.length < bestLen) { bestLen = cand.length; best = cand; }
        }
      }
    }
  }
  return best;
}

function main() {
  // Harness contract: the grader mounts the instance data at /input and
  // /output in its container, but under local grading it points the entry
  // at them through MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR instead, so
  // honour the env vars (argv still wins for local testing).
  const inRoot = process.argv[2] || process.env.MAKEFUN_INPUT_DIR || '/input';
  const outRoot = process.argv[3] || process.env.MAKEFUN_OUTPUT_DIR || '/output';
  buildTables();
  const lines = [];
  for (let i = 1; i <= 10; i++) {
    const id = 'i' + String(i).padStart(3, '0');
    const s = fs.readFileSync(path.join(inRoot, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(s);
    if (!cube) throw new Error('invalid cube ' + id);
    let sol = solveOne(cube, NODES_PER_CUBE, MAXD2);
    if (!sol) sol = solveOne(cube, 3000000, 18); // rescue pass, larger budget
    const text = sol ? sol.map(moveName).join(' ') : '';
    fs.mkdirSync(path.join(outRoot, id), { recursive: true });
    fs.writeFileSync(path.join(outRoot, id, 'solution.txt'), text + '\n', 'utf8');
    lines.push(id + ': ' + (sol ? sol.length + ' moves' : 'NO SOLUTION'));
  }
  console.error(lines.join('\n'));
}
main();
