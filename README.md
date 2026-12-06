# Rubik's Cube Solver

[![make.fun bounty](https://img.shields.io/badge/make.fun-rubiks--cube--solver--01-blue)](https://make.fun/competitions/rubiks-cube-solver-01-run-20261206)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node 22](https://img.shields.io/badge/Node-22-green.svg)](https://nodejs.org/)

A from-scratch Kociemba two-phase solver for the 3x3x3 cube, written in
plain JavaScript (Node 22, standard library only). One run answers 10
scrambled cubes with short move sequences in the half-turn metric.

It builds its cubie model, coordinate move tables and pruning tables at
startup — including combined twist/flip/slice and corner/edge-slice tables —
then searches phase 1 (to the G1 subgroup) and phase 2 with deterministic,
node-count budgets, so two executions write byte-identical outputs. It also
tries solving the inverse position and canonicalizes the final sequence.

Run it with `node main.ts` (optionally `node main.ts <input-dir>
<output-dir>` for local testing; the defaults are `/input` and `/output`).

Ref: x8txzvb2
