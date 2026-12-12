# Nonogram solver

A deterministic batch solver using line dynamic programming, propagation, probing and depth-first search. It runs directly on Node.js 24 without dependencies.

## Run

Each input directory contains one subdirectory per puzzle, with a file named `puzzle.txt`. The solver writes `solution.txt` under the matching subdirectory of the output directory, replacing existing solution files. Defaults are `/input` and `/output`.

```sh
mkdir -p example/in/sample
printf '3 1\n1 1\n1\n0\n1\n' > example/in/sample/puzzle.txt
MAKEFUN_INPUT_DIR=example/in MAKEFUN_OUTPUT_DIR=example/out node main.ts
cat example/out/sample/solution.txt
```

The first line contains width and height. Supply one clue line per row, then one per column. Each clue is a sequence of run lengths separated by spaces or tabs. Use `0` for an empty line. The example yields `#.#` followed by a newline.

The search has a per-puzzle work budget. If no solution is found within it, the program still writes a best-effort grid with unknown cells rendered as dots. Check the resulting clues before counting a puzzle as solved.

## Verify

Run `node --test main.test.mjs`. The tests use temporary input and output directories. They cover repeated spaces, tabs, CRLF and every 3×3 grid, including grids with non-unique solutions.
