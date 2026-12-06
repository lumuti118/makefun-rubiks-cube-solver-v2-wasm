# Rubik's Cube Solver v2 — WASM two-phase + round-robin + multi-axis

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/lumuti118/makefun-rubiks-cube-solver-v2-wasm/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/lumuti118/makefun-rubiks-cube-solver-v2-wasm/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A WebAssembly two-phase (Kociemba) Rubik's cube solver for the make.fun
[Rubik's Cube Solver $150 bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
($150, 50 paid places). The search core is written in AssemblyScript and
compiled to `solver.wasm`; `main.ts` loads it, drives the search, and writes
one `solution.txt` per cube. Written fresh in this session; no dependency on
the v1 repo.

## Result (practice set, local)

| | lengths (i001–i010) | score |
|---|---|---|
| v1 (submitted entry 01a2492f) | 19, 20, 20, 20, 19, 20, 20, 18, 19, 19 | 668.504 |
| **v2 (this repo)** | **19, 20, 19, 20, 19, 19, 20, 18, 19, 18** | **697.332** |

Deterministic: every search limit is a node count, never the wall clock;
no `Date.now()`, no `Math.random()`. Two local runs are byte-identical.
WASM runs ~28M nodes/s; wall time ~37–39s for 1B nodes (limit 60s).

## How it works

`solver.ts` (AssemblyScript) is a two-phase solver with a different search
from the kit's: phase 1 enumerates ALL G1 sequences at each depth d1 (no
best-first ordering), phase 2 runs round-robin over those states (bucketed
by d2min). Pruning tables are the standard Kociemba move + pruning tables
(twist 2187, flip 2048, FRtoBR 11880, URFtoDLF 20160, URtoDF 20160).
`main.ts` orchestrates the search with node budgets only, worst cubes
first:

1. **R1** — original axis, d1 = dist1..11, small budgets, all cubes first
   (every cube gets a solution before any cube gets deep search).
2. **R2** — original axis, d1 = 12, larger budget, all cubes.
3. **R3** — the other 5 axes, worst cubes first (best >= 20 only), d1 = 12.
4. **R4** — d1 = 13 for the worst cubes (best >= 20 only; partial
   enumeration is fine: deterministic).
5. **R5** — 1-premove screen for the worst cubes, leftover budget only.

A global node budget (1B nodes) caps everything. Every candidate solution
is replay-verified on the original cube (in `main.ts`, on the un-rotated
cubies) before it is accepted.

Note: the WASM module imports only `env.abort` (AssemblyScript stub
runtime). `new WebAssembly.Instance(module, {})` fails — instantiate with
`{ env: { abort } }`.

## Honest verdict

697.332 is above v1 (668.504), but BELOW the 750k submit gate and the
800+ stretch target, so this variant was NOT submitted — the v1 entry
(01a2492f) stays live. The gap is structural: two-phase caps at ~700k
whatever the node budget; reaching 750k needs ~18.1 moves on average
(v2: 19.1), which requires depth-14 search or a stronger algorithm class
than two-phase. This repo is kept as the recorded v2 work and as a
learning artifact.

## Files

- `main.ts` — entry point (run as `node /bot/main.ts`); reads
  `/input/<id>/cube.txt` (or `MAKEFUN_INPUT_DIR`), writes
  `/output/<id>/solution.txt` (or `MAKEFUN_OUTPUT_DIR`).
- `solver.ts` — AssemblyScript source of the two-phase search core.
- `solver.wasm` — compiled WASM module loaded by `main.ts`.
- `.makefun/freshness.json` — drand freshness proof (root commit only).

## License

MIT — see `LICENSE`.
