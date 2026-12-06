// main.ts — make.fun Rubik's Cube Solver v2 (WASM two-phase, round-robin).
// Loads solver.wasm from this file's directory (synchronously), solves every
// cube in MAKEFUN_INPUT_DIR, writes solution.txt per instance to
// MAKEFUN_OUTPUT_DIR. Deterministic: every search limit is a node count;
// no wall clock, no randomness. Every candidate solution is replay-verified
// on the original cube before it is accepted.
//
// Search plan (node budgets only, worst-first):
//   R1: original axis, d1 = dist1..11, small budgets.
//   R2: original axis, d1 = 12, larger budget.
//   R3: other 5 axes (worst cubes first, best >= 20 only), d1 = 12.
//   R4: d1 = 13 for the worst cubes (best >= 20 only; partial enumeration
//       is fine: deterministic).
//   R5: 1-premove screen for the worst cubes (best >= 20 only, leftover
//       budget only).
// A global node budget caps everything; the loop stops when it is spent.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------- cube model
const FACES = 'URFDLB';
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Corner/edge cubie tables for the six face turns (cubejs BASIC, MIT).
const B_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], [4, 1, 2, 0, 7, 5, 6, 3], [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4], [0, 2, 6, 3, 4, 1, 5, 7], [0, 1, 3, 7, 4, 5, 2, 6],
];
const B_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0], [2, 0, 0, 1, 1, 0, 0, 2], [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 0, 0, 2, 1, 0], [0, 0, 1, 2, 0, 0, 2, 1],
];
const B_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const B_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

type Cubies = { cp: number[]; co: number[]; ep: number[]; eo: number[] };
function solvedCubies(): Cubies {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneCubies(c: Cubies): Cubies {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
function turnCubies(c: Cubies, m: number): void {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let t = 0; t < times; t++) {
    const ncp = new Array<number>(8);
    const nco = new Array<number>(8);
    const nep = new Array<number>(12);
    const neo = new Array<number>(12);
    for (let to = 0; to < 8; to++) {
      const from = B_CP[f][to];
      ncp[to] = c.cp[from];
      nco[to] = (c.co[from] + B_CO[f][to]) % 3;
    }
    for (let to = 0; to < 12; to++) {
      const from = B_EP[f][to];
      nep[to] = c.ep[from];
      neo[to] = (c.eo[from] + B_EO[f][to]) % 2;
    }
    c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
  }
}
function isSolved(c: Cubies): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
function replayOk(cube: Cubies, moves: number[]): boolean {
  const c = cloneCubies(cube);
  for (const m of moves) turnCubies(c, m);
  return isSolved(c);
}

// Facelet tables for parsing a 54-letter facelet string (Kociemba net).
const fl = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fl('U', 9), fl('R', 1), fl('F', 3)], [fl('U', 7), fl('F', 1), fl('L', 3)],
  [fl('U', 1), fl('L', 1), fl('B', 3)], [fl('U', 3), fl('B', 1), fl('R', 3)],
  [fl('D', 3), fl('F', 9), fl('R', 7)], [fl('D', 1), fl('L', 9), fl('F', 7)],
  [fl('D', 7), fl('B', 9), fl('L', 7)], [fl('D', 9), fl('R', 9), fl('B', 7)],
];
const EDGE_FACELET = [
  [fl('U', 6), fl('R', 2)], [fl('U', 8), fl('F', 2)], [fl('U', 4), fl('L', 2)], [fl('U', 2), fl('B', 2)],
  [fl('D', 6), fl('R', 8)], [fl('D', 2), fl('F', 8)], [fl('D', 4), fl('L', 8)], [fl('D', 8), fl('B', 8)],
  [fl('F', 6), fl('R', 4)], [fl('F', 4), fl('L', 6)], [fl('B', 6), fl('L', 4)], [fl('B', 4), fl('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
function cubiesToFacelets(c: Cubies): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}
function faceletsToCubies(s: string): Cubies | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubies();
  const seenC = new Set<number>();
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
  const seenE = new Set<number>();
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
  if (cubiesToFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------- axis rotation
// Rotate a facelet string by a whole-cube rotation R (3x3 signed permutation,
// det +1): facelets move positions AND their colour letters are renamed by the
// face permutation of R, so centres stay valid. A solution for the rotated
// cube maps back via the inverse rotation on face normals.
const NORM = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function posOf(f: number, r: number, c: number): number[] {
  switch (f) {
    case 0: return [c - 1, 1, r - 1];
    case 1: return [1, 1 - r, 1 - c];
    case 2: return [c - 1, 1 - r, 1];
    case 3: return [c - 1, -1, 1 - r];
    case 4: return [-1, 1 - r, c - 1];
    default: return [1 - c, 1 - r, -1];
  }
}
const keyOf = (p: number[], n: number[]): string => p.join(',') + '|' + n.join(',');
const faceletIndex = new Map<string, number>();
for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++)
  faceletIndex.set(keyOf(posOf(f, r, c), NORM[f]), f * 9 + r * 3 + c);
const normalToFace = new Map<string, number>(NORM.map((n, i) => [n.join(','), i]));
function matVec(M: number[][], v: number[]): number[] {
  return [
    M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
    M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
    M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
  ];
}
function transpose(M: number[][]): number[][] {
  return [[M[0][0], M[1][0], M[2][0]], [M[0][1], M[1][1], M[2][1]], [M[0][2], M[1][2], M[2][2]]];
}
function cross(a: number[], b: number[]): number[] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function rotationFor(du: number[], df: number[]): number[][] {
  const dr = cross(du, df);
  const B = [[du[0], df[0], dr[0]], [du[1], df[1], dr[1]], [du[2], df[2], dr[2]]];
  const Bt = transpose(B);
  const A = [[0, 0, 1], [1, 0, 0], [0, 1, 0]];
  const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) M[i][j] += A[i][k] * Bt[k][j];
  return M;
}
type Axis = { name: string; M: number[][]; Minv: number[][] };
const AXES: Axis[] = [];
for (let ui = 0; ui < 6; ui++) {
  const du = NORM[ui];
  const df = NORM.find((n) => n[0] * du[0] + n[1] * du[1] + n[2] * du[2] === 0) as number[];
  const M = rotationFor(du, df);
  AXES.push({ name: FACES[ui] + '->U', M, Minv: transpose(M) });
}
function rotateFacelets(s: string, M: number[][]): string {
  const Minv = transpose(M);
  const out = new Array<string>(54);
  for (let j = 0; j < 54; j++) {
    const f = (j / 9) | 0, r = ((j % 9) / 3) | 0, c = j % 3;
    const p = matVec(Minv, posOf(f, r, c));
    const n = matVec(Minv, NORM[f]);
    const src = faceletIndex.get(keyOf(p, n)) as number;
    const oldFace = FACES.indexOf(s[src]);
    const newFace = normalToFace.get(matVec(M, NORM[oldFace]).join(',')) as number;
    out[j] = FACES[newFace];
  }
  return out.join('');
}
function mapMoveBack(m: number, Minv: number[][]): number {
  const face = (m / 3) | 0, pow = m % 3;
  const n = matVec(Minv, NORM[face]);
  const origFace = normalToFace.get(n.join(',')) as number;
  return origFace * 3 + pow;
}

// ---------------------------------------------------------------- WASM loading
const HERE = dirname(fileURLToPath(import.meta.url));
const wasmBytes = readFileSync(join(HERE, 'solver.wasm'));
const wasmModule = new WebAssembly.Module(wasmBytes);
// NOTE: the module imports only env.abort (AssemblyScript stub runtime); it is
// never called by correct code. An empty import object cannot instantiate it.
const wasmInstance = new WebAssembly.Instance(wasmModule, { env: { abort: (): never => { throw new Error('wasm abort'); } } });
const W = wasmInstance.exports as unknown as {
  memory: WebAssembly.Memory;
  init: () => void;
  cubePtr: () => number;
  solPtr: () => number;
  setCube: () => void;
  rootDist1: () => number;
  solve: (d1: number, budget: number, targetLen: number) => number;
  nodesUsed: () => number;
  lastG1Count: () => number;
};
W.init();

function memI32(): Int32Array { return new Int32Array(W.memory.buffer); }
function memU8(): Uint8Array { return new Uint8Array(W.memory.buffer); }
function setWasmCube(c: Cubies): void {
  const v = memI32();
  const base = W.cubePtr() / 4;
  for (let i = 0; i < 8; i++) { v[base + i] = c.cp[i]; v[base + 8 + i] = c.co[i]; }
  for (let i = 0; i < 12; i++) { v[base + 16 + i] = c.ep[i]; v[base + 28 + i] = c.eo[i]; }
  W.setCube();
}
function readWasmSol(len: number): number[] {
  const v = memU8();
  const base = W.solPtr();
  const out: number[] = [];
  for (let i = 0; i < len; i++) out.push(v[base + i]);
  return out;
}

// ---------------------------------------------------------------- orchestration
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Global deterministic node budget for the whole run (WASM runs ~30M nodes/s;
// this keeps wall time comfortably inside the 60 s limit).
const TOTAL_BUDGET = 1000000000;
let spentTotal = 0;

type Best = { len: number; moves: number[] };
const ids = readdirSync(I).sort();
const cubes = new Map<string, Cubies>();
const best = new Map<string, Best>();
for (const id of ids) {
  const cube = faceletsToCubies(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  cubes.set(id, cube);
  best.set(id, { len: 99, moves: [] });
}

// One WASM call for (cube, d1) with a node budget; accepts the result only if
// it improves the cube's best AND replays to solved on the original cube.
function trySolve(id: string, cube: Cubies, d1: number, budget: number, mapBack: (moves: number[]) => number[]): boolean {
  if (spentTotal + budget > TOTAL_BUDGET) budget = TOTAL_BUDGET - spentTotal;
  if (budget <= 0) return false;
  setWasmCube(cube);
  const cur = best.get(id) as Best;
  const r = W.solve(d1, budget, cur.len);
  const used = W.nodesUsed();
  spentTotal += used;
  if (process.env.MAKEFUN_DEBUG) console.error(`[dbg] ${id} d1=${d1} budget=${budget} used=${used} result=${r} best=${cur.len} spentTotal=${spentTotal}`);
  if (r > 0 && r < cur.len) {
    const moves = mapBack(readWasmSol(r));
    const orig = cubes.get(id) as Cubies;
    if (replayOk(orig, moves)) {
      best.set(id, { len: r, moves });
      return true;
    }
  }
  return false;
}
const identity = (moves: number[]): number[] => moves;

// R1: original axis, d1 up to 11, for ALL cubes first (fair: every cube gets
// a solution before any cube gets deep search).
for (const id of ids) {
  const cube = cubes.get(id) as Cubies;
  setWasmCube(cube);
  const d1min = W.rootDist1();
  for (let d1 = d1min; d1 <= 11; d1++) {
    const budget = d1 <= 9 ? 2000000 : d1 === 10 ? 8000000 : 15000000;
    trySolve(id, cube, d1, budget, identity);
    if (spentTotal >= TOTAL_BUDGET) break;
  }
  if (spentTotal >= TOTAL_BUDGET) break;
}
// R2: original axis, d1 = 12, for ALL cubes.
for (const id of ids) {
  if (spentTotal >= TOTAL_BUDGET) break;
  trySolve(id, cubes.get(id) as Cubies, 12, 50000000, identity);
}

// R3: other axes, worst cubes first, d1 = 12 only. Only cubes still at
// 20+ can gain here (cubes already at 18-19 are at the two-phase floor for
// d1 <= 12); stop a cube once it reaches 18.
{
  const order = ids.slice().sort((a, b) => (best.get(b) as Best).len - (best.get(a) as Best).len || (a < b ? -1 : 1));
  for (const id of order) {
    if (spentTotal >= TOTAL_BUDGET) break;
    if ((best.get(id) as Best).len < 20) continue;
    const orig = cubes.get(id) as Cubies;
    const facelets = cubiesToFacelets(orig);
    for (let ax = 1; ax < 6; ax++) {
      if (spentTotal >= TOTAL_BUDGET) break;
      if ((best.get(id) as Best).len <= 18) break;
      const axis = AXES[ax];
      const rc = faceletsToCubies(rotateFacelets(facelets, axis.M));
      if (rc === null) throw new Error(`axis ${axis.name} produced no cube for ${id}`);
      const mapBack = (moves: number[]): number[] => moves.map((m) => mapMoveBack(m, axis.Minv));
      trySolve(id, rc, 12, 40000000, mapBack);
    }
  }
}

// R4: d1 = 13 for the worst cubes (original axis).
{
  const order = ids.slice().sort((a, b) => (best.get(b) as Best).len - (best.get(a) as Best).len || (a < b ? -1 : 1));
  for (const id of order) {
    if (spentTotal >= TOTAL_BUDGET) break;
    if ((best.get(id) as Best).len < 20) continue;
    trySolve(id, cubes.get(id) as Cubies, 13, 100000000, identity);
  }
}

// R5: 1-premove screen for the worst cubes with whatever budget is left.
{
  const order = ids.slice().sort((a, b) => (best.get(b) as Best).len - (best.get(a) as Best).len || (a < b ? -1 : 1));
  for (const id of order) {
    if (spentTotal >= TOTAL_BUDGET) break;
    if ((best.get(id) as Best).len < 20) continue;
    if (spentTotal >= TOTAL_BUDGET) break;
    const orig = cubes.get(id) as Cubies;
    for (let m = 0; m < 18; m++) {
      if (spentTotal >= TOTAL_BUDGET) break;
      const pc = cloneCubies(orig);
      turnCubies(pc, m);
      const mapBack = (moves: number[]): number[] => [m, ...moves];
      trySolve(id, pc, 11, 5000000, mapBack);
    }
  }
}

// ---------------------------------------------------------------- output
for (const id of ids) {
  const b = best.get(id) as Best;
  const orig = cubes.get(id) as Cubies;
  const text = b.len < 99 && replayOk(orig, b.moves) ? b.moves.map(moveName).join(' ') + '\n' : '\n';
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), text);
}
