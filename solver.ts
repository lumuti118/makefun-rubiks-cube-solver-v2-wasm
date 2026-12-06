// solver.ts — two-phase (Kociemba/cubejs) Rubik's cube solver in AssemblyScript.
// Ported from the kit's twophase/cube logic (MIT, cubejs) with a different search:
// phase 1 enumerates ALL G1 sequences at each depth d1 (no best-first ordering),
// phase 2 runs round-robin over those states (bucketed by d2min). Deterministic:
// every limit is a node count, never wall time.
//
// Interface (called from main.ts, synchronously):
//   init()                                build move + pruning tables once
//   cubePtr() -> i32                      address of 40 x i32 cubie buffer (cp[8], co[8], ep[12], eo[12])
//   solPtr()  -> i32                      address of solution buffer (bytes = move numbers 0..17)
//   setCube()                             read cubePtr buffer into root coordinates
//   rootDist1() -> i32                    phase-1 distance lower bound of the set cube
//   solve(d1, nodeBudget, targetLen) -> i32
//                                         best total length found for this d1 (or -1); best moves in solPtr buffer
//   nodesUsed() -> i32                    nodes spent by the last solve() call
//   lastG1Count() -> i32                  G1 states collected by the last solve() call

// ---------------------------------------------------------------- constants
const N_TWIST: i32 = 2187;
const N_FLIP: i32 = 2048;
const N_FRTOBR: i32 = 11880;
const N_SLICE1: i32 = 495;
const N_SLICE2: i32 = 24;
const N_URFTODLF: i32 = 20160;
const N_URTODF: i32 = 20160;
const N_PARITY: i32 = 2;
const MAXG1: i32 = 800000;
const MAXD1: i32 = 14;

// Cubejs BASIC face turns: cp/co (corners), ep/eo (edges), faces U R F D L B.
// newcp[to] = cp[BCP[f][to]]; newco[to] = (co[BCP[f][to]] + BCO[f][to]) % 3, etc.
const B_CP: i32[] = [
  3, 0, 1, 2, 4, 5, 6, 7,
  4, 1, 2, 0, 7, 5, 6, 3,
  1, 5, 2, 3, 0, 4, 6, 7,
  0, 1, 2, 3, 5, 6, 7, 4,
  0, 2, 6, 3, 4, 1, 5, 7,
  0, 1, 3, 7, 4, 5, 2, 6,
];
const B_CO: i32[] = [
  0, 0, 0, 0, 0, 0, 0, 0,
  2, 0, 0, 1, 1, 0, 0, 2,
  1, 2, 0, 0, 2, 1, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0,
  0, 1, 2, 0, 0, 2, 1, 0,
  0, 0, 1, 2, 0, 0, 2, 1,
];
const B_EP: i32[] = [
  3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11,
  8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0,
  0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11,
  0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11,
  0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11,
  0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7,
];
const B_EO: i32[] = [
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1,
];
// PARITY_MOVE[parity][m]: corner parity after move m.
const PARITY_MOVE: i32[] = [
  1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1,
  0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
];
// Phase-2 moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2: i32[] = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

// ---------------------------------------------------------------- tables (allocated in init)
let twistTab: Int32Array = new Int32Array(0);
let flipTab: Int32Array = new Int32Array(0);
let frTab: Int32Array = new Int32Array(0);
let udTab: Int32Array = new Int32Array(0);
let urTab: Int32Array = new Int32Array(0);
let urtoulTab: Int32Array = new Int32Array(0);
let ubtodfTab: Int32Array = new Int32Array(0);
let mergeTab: Int32Array = new Int32Array(0);
let sliceFlip: Uint8Array = new Uint8Array(0);
let sliceTwist: Uint8Array = new Uint8Array(0);
let sliceUrParity: Uint8Array = new Uint8Array(0);
let sliceUdParity: Uint8Array = new Uint8Array(0);
let inMoves2: Uint8Array = new Uint8Array(0);
let tablesReady: bool = false;

// Scratch cubie arrays for table generation and coordinate extraction.
let scp: Int32Array = new Int32Array(8);
let sco: Int32Array = new Int32Array(8);
let sep: Int32Array = new Int32Array(12);
let seo: Int32Array = new Int32Array(12);
let tcp: Int32Array = new Int32Array(8);
let tco: Int32Array = new Int32Array(8);
let tep: Int32Array = new Int32Array(12);
let teo: Int32Array = new Int32Array(12);
let ourArr: Int32Array = new Int32Array(12);

// Buffers shared with JS.
const cubeBuf: Int32Array = new Int32Array(40);
const solBuf: Uint8Array = new Uint8Array(64);

// Search state.
let rootFlip: i32 = 0;
let rootTwist: i32 = 0;
let rootFr: i32 = 0;
let rootUd: i32 = 0;
let rootUrtoul: i32 = 0;
let rootUbtodf: i32 = 0;
let rootParity: i32 = 0;
let rootD1: i32 = 0;
let nodes: i32 = 0;
let nodeBudget: i32 = 0;
let stopFlag: bool = false;
let bestBound: i32 = 99;
let foundLen: i32 = -1;
let curD1: i32 = 0;
let minD2: i32 = 99;
let g1Count: i32 = 0;
let path: Uint8Array = new Uint8Array(32);
let g1Path: Uint8Array = new Uint8Array(0);
let g1Ur: Int32Array = new Int32Array(0);
let g1Ud: Int32Array = new Int32Array(0);
let g1Fr: Int32Array = new Int32Array(0);
let g1Par: Uint8Array = new Uint8Array(0);
let g1Last: Uint8Array = new Uint8Array(0);
let g1D2min: Uint8Array = new Uint8Array(0);
let lastG1: i32 = 0;
let lastNodes: i32 = 0;

// ---------------------------------------------------------------- small helpers
function cnk(n: i32, k: i32): i32 {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s: i32 = 1;
  let i: i32 = n;
  let j: i32 = 1;
  while (i != n - k) { s *= i; s /= j; i--; j++; }
  return s;
}
function factorial(n: i32): i32 {
  let r: i32 = 1;
  for (let i: i32 = 2; i <= n; i++) r *= i;
  return r;
}
function rotL(a: Int32Array, l: i32, r: i32): void {
  const t: i32 = a[l];
  for (let i: i32 = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
}
function rotR(a: Int32Array, l: i32, r: i32): void {
  const t: i32 = a[r];
  for (let i: i32 = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
}
function cornerMultiply(f: i32): void {
  const base: i32 = f * 8;
  for (let to: i32 = 0; to < 8; to++) {
    const from: i32 = B_CP[base + to];
    tcp[to] = scp[from];
    tco[to] = (sco[from] + B_CO[base + to]) % 3;
  }
  for (let i: i32 = 0; i < 8; i++) { scp[i] = tcp[i]; sco[i] = tco[i]; }
}
function edgeMultiply(f: i32): void {
  const base: i32 = f * 12;
  for (let to: i32 = 0; to < 12; to++) {
    const from: i32 = B_EP[base + to];
    tep[to] = sep[from];
    teo[to] = (seo[from] + B_EO[base + to]) % 2;
  }
  for (let i: i32 = 0; i < 12; i++) { sep[i] = tep[i]; seo[i] = teo[i]; }
}
// permutationIndex set/get on the scratch cubie arrays.
function permSet(corners: bool, start: i32, end: i32, fromEnd: bool, index: i32): void {
  const maxOur: i32 = end - start;
  const maxB: i32 = factorial(maxOur + 1);
  const maxAll: i32 = corners ? 7 : 11;
  for (let i: i32 = 0; i <= maxOur; i++) ourArr[i] = i + start;
  let b: i32 = index % maxB;
  let a: i32 = index / maxB;
  if (corners) { for (let i: i32 = 0; i <= maxAll; i++) scp[i] = -1; }
  else { for (let i: i32 = 0; i <= maxAll; i++) sep[i] = -1; }
  for (let j: i32 = 1; j <= maxOur; j++) {
    let k: i32 = b % (j + 1);
    b = b / (j + 1);
    while (k > 0) { rotR(ourArr, 0, j); k--; }
  }
  let x: i32 = maxOur;
  if (fromEnd) {
    for (let j: i32 = 0; j <= maxAll; j++) {
      const c: i32 = cnk(maxAll - j, x + 1);
      if (a - c >= 0) {
        if (corners) scp[j] = ourArr[maxOur - x]; else sep[j] = ourArr[maxOur - x];
        a -= c; x--;
      }
    }
  } else {
    for (let j: i32 = maxAll; j >= 0; j--) {
      const c: i32 = cnk(j, x + 1);
      if (a - c >= 0) {
        if (corners) scp[j] = ourArr[x]; else sep[j] = ourArr[x];
        a -= c; x--;
      }
    }
  }
}
function permGet(corners: bool, start: i32, end: i32, fromEnd: bool): i32 {
  const maxOur: i32 = end - start;
  const maxB: i32 = factorial(maxOur + 1);
  const maxAll: i32 = corners ? 7 : 11;
  for (let i: i32 = 0; i <= maxOur; i++) ourArr[i] = -1;
  let a: i32 = 0;
  let b: i32 = 0;
  let x: i32 = 0;
  if (fromEnd) {
    for (let j: i32 = maxAll; j >= 0; j--) {
      const p: i32 = corners ? scp[j] : sep[j];
      if (start <= p && p <= end) {
        a += cnk(maxAll - j, x + 1);
        ourArr[maxOur - x] = p;
        x++;
      }
    }
  } else {
    for (let j: i32 = 0; j <= maxAll; j++) {
      const p: i32 = corners ? scp[j] : sep[j];
      if (start <= p && p <= end) {
        a += cnk(j, x + 1);
        ourArr[x] = p;
        x++;
      }
    }
  }
  for (let j: i32 = maxOur; j >= 0; j--) {
    let k: i32 = 0;
    while (ourArr[j] != start + j) { rotL(ourArr, 0, j); k++; }
    b = (j + 1) * b + k;
  }
  return a * maxB + b;
}
function twistSet(twist: i32): void {
  let parity: i32 = 0;
  let t: i32 = twist;
  for (let i: i32 = 6; i >= 0; i--) {
    const o: i32 = t % 3;
    t = t / 3;
    sco[i] = o;
    parity += o;
  }
  sco[7] = (3 - (parity % 3)) % 3;
}
function twistGet(): i32 {
  let v: i32 = 0;
  for (let i: i32 = 0; i <= 6; i++) v = 3 * v + sco[i];
  return v;
}
function flipSet(flip: i32): void {
  let parity: i32 = 0;
  let f: i32 = flip;
  for (let i: i32 = 10; i >= 0; i--) {
    const o: i32 = f % 2;
    f = f / 2;
    seo[i] = o;
    parity += o;
  }
  seo[11] = (2 - (parity % 2)) % 2;
}
function flipGet(): i32 {
  let v: i32 = 0;
  for (let i: i32 = 0; i <= 10; i++) v = 2 * v + seo[i];
  return v;
}
function cornerParity(): i32 {
  let s: i32 = 0;
  for (let i: i32 = 7; i >= 1; i--) for (let j: i32 = i - 1; j >= 0; j--) if (scp[j] > scp[i]) s++;
  return s % 2;
}

// ---------------------------------------------------------------- table generation
// kind: 0 twist, 1 flip, 2 FRtoBR, 3 URFtoDLF, 4 URtoDF, 5 URtoUL, 6 UBtoDF
function buildMoveTable(tab: Int32Array, size: i32, kind: i32): void {
  for (let i: i32 = 0; i < size; i++) {
    if (kind == 0) twistSet(i);
    else if (kind == 1) flipSet(i);
    else if (kind == 2) permSet(false, 8, 11, true, i);
    else if (kind == 3) permSet(true, 0, 5, false, i);
    else if (kind == 4) permSet(false, 0, 5, false, i);
    else if (kind == 5) permSet(false, 0, 2, false, i);
    else permSet(false, 3, 5, false, i);
    for (let f: i32 = 0; f < 6; f++) {
      for (let k: i32 = 0; k < 3; k++) {
        if (kind == 0 || kind == 3) cornerMultiply(f); else edgeMultiply(f);
        let v: i32;
        if (kind == 0) v = twistGet();
        else if (kind == 1) v = flipGet();
        else if (kind == 2) v = permGet(false, 8, 11, true);
        else if (kind == 3) v = permGet(true, 0, 5, false);
        else if (kind == 4) v = permGet(false, 0, 5, false);
        else if (kind == 5) v = permGet(false, 0, 2, false);
        else v = permGet(false, 3, 5, false);
        tab[i * 18 + f * 3 + k] = v;
      }
      if (kind == 0 || kind == 3) cornerMultiply(f); else edgeMultiply(f);
    }
  }
}
function bfsPrune(tab: Uint8Array, size: i32, queue: Int32Array, kind: i32): void {
  // kind: 0 sliceFlip, 1 sliceTwist, 2 sliceURtoDFParity, 3 sliceURFtoDLFParity
  tab.fill(255);
  tab[0] = 0;
  queue[0] = 0;
  let head: i32 = 0;
  let tail: i32 = 1;
  let done: i32 = 1;
  while (head < tail && done < size) {
    const s: i32 = queue[head++];
    const d: i32 = tab[s] + 1;
    if (kind == 0 || kind == 1) {
      const coord: i32 = s / N_SLICE1;
      const slice: i32 = s % N_SLICE1;
      const mt: Int32Array = kind == 0 ? flipTab : twistTab;
      for (let m: i32 = 0; m < 18; m++) {
        const nc: i32 = mt[coord * 18 + m];
        const ns: i32 = frTab[(slice * 24) * 18 + m] / 24;
        const t: i32 = nc * N_SLICE1 + ns;
        if (tab[t] == 255) { tab[t] = d; queue[tail++] = t; done++; }
      }
    } else {
      const parity: i32 = s % 2;
      const fr: i32 = (s / 2) % N_SLICE2;
      const coord: i32 = s / 2 / N_SLICE2;
      const mt: Int32Array = kind == 2 ? urTab : udTab;
      for (let k: i32 = 0; k < 10; k++) {
        const m: i32 = MOVES2[k];
        const nc: i32 = mt[coord * 18 + m];
        const nf: i32 = frTab[fr * 18 + m];
        const np: i32 = PARITY_MOVE[parity * 18 + m];
        const t: i32 = (nc * N_SLICE2 + nf) * 2 + np;
        if (tab[t] == 255) { tab[t] = d; queue[tail++] = t; done++; }
      }
    }
  }
}
export function init(): void {
  if (tablesReady) return;
  twistTab = new Int32Array(N_TWIST * 18);
  flipTab = new Int32Array(N_FLIP * 18);
  frTab = new Int32Array(N_FRTOBR * 18);
  udTab = new Int32Array(N_URFTODLF * 18);
  urTab = new Int32Array(N_URTODF * 18);
  buildMoveTable(twistTab, N_TWIST, 0);
  buildMoveTable(flipTab, N_FLIP, 1);
  buildMoveTable(frTab, N_FRTOBR, 2);
  buildMoveTable(udTab, N_URFTODLF, 3);
  buildMoveTable(urTab, N_URTODF, 4);
  urtoulTab = new Int32Array(1320 * 18);
  ubtodfTab = new Int32Array(1320 * 18);
  buildMoveTable(urtoulTab, 1320, 5);
  buildMoveTable(ubtodfTab, 1320, 6);
  mergeTab = new Int32Array(336 * 336);
  {
    const aEp = new Int32Array(12);
    const bEp = new Int32Array(12);
    for (let x: i32 = 0; x < 336; x++) {
      for (let y: i32 = 0; y < 336; y++) {
        permSet(false, 0, 2, false, x);
        for (let i: i32 = 0; i < 12; i++) aEp[i] = sep[i];
        permSet(false, 3, 5, false, y);
        for (let i: i32 = 0; i < 12; i++) bEp[i] = sep[i];
        let v: i32 = 0;
        for (let i: i32 = 0; i < 8; i++) {
          if (aEp[i] != -1) {
            if (bEp[i] != -1) { v = -1; break; }
            bEp[i] = aEp[i];
          }
        }
        if (v == -1) { mergeTab[x * 336 + y] = -1; continue; }
        for (let i: i32 = 0; i < 12; i++) sep[i] = bEp[i];
        mergeTab[x * 336 + y] = permGet(false, 0, 5, false);
      }
    }
  }
  sliceFlip = new Uint8Array(N_SLICE1 * N_FLIP);
  sliceTwist = new Uint8Array(N_SLICE1 * N_TWIST);
  sliceUrParity = new Uint8Array(N_SLICE2 * N_URTODF * N_PARITY);
  sliceUdParity = new Uint8Array(N_SLICE2 * N_URFTODLF * N_PARITY);
  const queue = new Int32Array(N_SLICE1 * N_TWIST);
  bfsPrune(sliceFlip, N_SLICE1 * N_FLIP, queue, 0);
  bfsPrune(sliceTwist, N_SLICE1 * N_TWIST, queue, 1);
  bfsPrune(sliceUrParity, N_SLICE2 * N_URTODF * N_PARITY, queue, 2);
  bfsPrune(sliceUdParity, N_SLICE2 * N_URFTODLF * N_PARITY, queue, 3);
  inMoves2 = new Uint8Array(18);
  for (let k: i32 = 0; k < 10; k++) inMoves2[MOVES2[k]] = 1;
  g1Path = new Uint8Array(MAXG1 * MAXD1);
  g1Ur = new Int32Array(MAXG1);
  g1Ud = new Int32Array(MAXG1);
  g1Fr = new Int32Array(MAXG1);
  g1Par = new Uint8Array(MAXG1);
  g1Last = new Uint8Array(MAXG1);
  g1D2min = new Uint8Array(MAXG1);
  tablesReady = true;
}

// ---------------------------------------------------------------- distances
function dist1(flip: i32, twist: i32, slice: i32): i32 {
  const a: i32 = sliceFlip[flip * N_SLICE1 + slice];
  const b: i32 = sliceTwist[twist * N_SLICE1 + slice];
  return a > b ? a : b;
}
function dist2(urtodf: i32, urftodlf: i32, fr: i32, parity: i32): i32 {
  const a: i32 = sliceUrParity[(urtodf * N_SLICE2 + fr) * 2 + parity];
  const b: i32 = sliceUdParity[(urftodlf * N_SLICE2 + fr) * 2 + parity];
  return a > b ? a : b;
}

// ---------------------------------------------------------------- cube loading
export function cubePtr(): i32 { return cubeBuf.dataStart as i32; }
export function solPtr(): i32 { return solBuf.dataStart as i32; }
export function setCube(): void {
  for (let i: i32 = 0; i < 8; i++) { scp[i] = cubeBuf[i]; sco[i] = cubeBuf[8 + i]; }
  for (let i: i32 = 0; i < 12; i++) { sep[i] = cubeBuf[16 + i]; seo[i] = cubeBuf[28 + i]; }
  rootFlip = flipGet();
  rootTwist = twistGet();
  rootFr = permGet(false, 8, 11, true);
  rootUd = permGet(true, 0, 5, false);
  rootUrtoul = permGet(false, 0, 2, false);
  rootUbtodf = permGet(false, 3, 5, false);
  rootParity = cornerParity();
  rootD1 = dist1(rootFlip, rootTwist, rootFr / 24);
}
export function rootDist1(): i32 { return rootD1; }
export function nodesUsed(): i32 { return lastNodes; }
export function lastG1Count(): i32 { return lastG1; }

// ---------------------------------------------------------------- phase 1 enumeration
function enumP1(depth: i32, togo: i32, flip: i32, twist: i32, slice: i32, fr: i32, ud: i32, urtoul: i32, ubtodf: i32, par: i32, lastFace: i32): void {
  nodes++;
  if (nodes > nodeBudget) { stopFlag = true; return; }
  if (togo == 0) {
    if (dist1(flip, twist, slice) == 0 && (depth == 0 || inMoves2[path[depth - 1]] == 0)) {
      if (urtoul >= 336 || ubtodf >= 336) return;
      const urtodf: i32 = mergeTab[urtoul * 336 + ubtodf];
      if (urtodf < 0) return;
      const d2: i32 = dist2(urtodf, ud, fr, par);
      if (curD1 + d2 < bestBound && g1Count < MAXG1) {
        const idx: i32 = g1Count;
        for (let k: i32 = 0; k < curD1; k++) g1Path[idx * MAXD1 + k] = path[k];
        g1Ur[idx] = urtodf;
        g1Ud[idx] = ud;
        g1Fr[idx] = fr;
        g1Par[idx] = par;
        g1Last[idx] = lastFace;
        g1D2min[idx] = d2;
        if (d2 < minD2) minD2 = d2;
        g1Count++;
      }
    }
    return;
  }
  if (dist1(flip, twist, slice) > togo) return;
  for (let face: i32 = 0; face < 6; face++) {
    if (lastFace != 6 && (face == lastFace || face == lastFace - 3)) continue;
    for (let p: i32 = 0; p < 3; p++) {
      const m: i32 = face * 3 + p;
      path[depth] = m;
      const nfr: i32 = frTab[fr * 18 + m];
      enumP1(depth + 1, togo - 1,
        flipTab[flip * 18 + m], twistTab[twist * 18 + m], nfr / 24, nfr,
        udTab[ud * 18 + m], urtoulTab[urtoul * 18 + m], ubtodfTab[ubtodf * 18 + m], PARITY_MOVE[par * 18 + m], face);
      if (stopFlag) return;
    }
  }
}

// ---------------------------------------------------------------- phase 2 (exact depth)
function p2rec(depth: i32, togo: i32, a: i32, b: i32, fr: i32, par: i32, lastFace: i32): bool {
  nodes++;
  if (nodes > nodeBudget) { stopFlag = true; return false; }
  const d: i32 = dist2(a, b, fr, par);
  if (d > togo) return false;
  if (togo == 0) return d == 0;
  for (let k: i32 = 0; k < 10; k++) {
    const m: i32 = MOVES2[k];
    const face: i32 = m / 3;
    if (lastFace != 6 && (face == lastFace || face == lastFace - 3)) continue;
    path[depth] = m;
    if (p2rec(depth + 1, togo - 1, urTab[a * 18 + m], udTab[b * 18 + m], frTab[fr * 18 + m], PARITY_MOVE[par * 18 + m], face)) return true;
    if (stopFlag) return false;
  }
  return false;
}
function p2run(entry: i32, tryD2: i32): bool {
  for (let k: i32 = 0; k < curD1; k++) path[k] = g1Path[entry * MAXD1 + k];
  return p2rec(curD1, tryD2, g1Ur[entry], g1Ud[entry], g1Fr[entry], g1Par[entry], g1Last[entry]);
}

// ---------------------------------------------------------------- solve one d1
export function solve(d1: i32, budget: i32, targetLen: i32): i32 {
  nodeBudget = budget;
  nodes = 0;
  stopFlag = false;
  bestBound = targetLen;
  foundLen = -1;
  curD1 = d1;
  g1Count = 0;
  minD2 = 99;
  if (d1 < rootD1 || d1 >= bestBound) { lastNodes = 0; lastG1 = 0; return -1; }
  enumP1(0, d1, rootFlip, rootTwist, rootFr / 24, rootFr, rootUd, rootUrtoul, rootUbtodf, rootParity, 6);
  lastG1 = g1Count;
  if (!stopFlag && g1Count > 0) {
    for (let tryD2: i32 = minD2; curD1 + tryD2 < bestBound; tryD2++) {
      for (let i: i32 = 0; i < g1Count; i++) {
        if (stopFlag) break;
        if (i32(g1D2min[i]) > tryD2) continue;
        if (p2run(i, tryD2)) {
          foundLen = curD1 + tryD2;
          bestBound = foundLen;
          for (let k: i32 = 0; k < foundLen; k++) solBuf[k] = path[k];
          break;
        }
      }
      if (foundLen >= 0 || stopFlag) break;
    }
  }
  lastNodes = nodes;
  return foundLen;
}
