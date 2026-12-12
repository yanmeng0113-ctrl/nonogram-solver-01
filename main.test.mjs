import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function solve(cases) {
  const root = mkdtempSync(join(tmpdir(), 'nonogram-'));
  try {
    const input = join(root, 'in'), output = join(root, 'out');
    cases.forEach((puzzle, i) => {
      const dir = join(input, String(i));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'puzzle.txt'), puzzle);
    });
    const child = spawnSync(process.execPath, [fileURLToPath(new URL('./main.ts', import.meta.url))], {
      env: { ...process.env, MAKEFUN_INPUT_DIR: input, MAKEFUN_OUTPUT_DIR: output },
      encoding: 'utf8', timeout: 15000,
    });
    assert.equal(child.status, 0, child.stderr);
    return cases.map((_, i) => readFileSync(join(output, String(i), 'solution.txt'), 'utf8'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('width, height and non-adjacent clues accept whitespace and CRLF', () => {
  assert.deepEqual(solve(['3  1\r\n1 1\r\n1\r\n0\r\n1\r\n', '3 1\n1\t1\n1\n0\n1\n',
    '3\t1\n1   1\n1\n0\n1\n']), ['#.#\n', '#.#\n', '#.#\n']);
});

test('all 512 possible 3x3 inputs satisfy their clues and reruns are identical', () => {
  const clue = line => (line.match(/#+/g) || []).map(run => run.length).join(' ') || '0';
  const puzzle = rows => ['3 3', ...rows.map(clue),
    ...[0, 1, 2].map(x => clue(rows.map(row => row[x]).join('')))].join('\n') + '\n';
  const cases = Array.from({ length: 512 }, (_, mask) =>
    puzzle(Array.from({ length: 3 }, (_, y) => [0, 1, 2].map(x =>
      mask & (1 << (y * 3 + x)) ? '#' : '.').join(''))));
  const output = solve(cases);
  assert.deepEqual(output, solve(cases));
  output.forEach((data, i) => {
    assert.match(data, /^(?:[#.]{3}\n){3}$/);
    assert.equal(puzzle(data.trim().split('\n')), cases[i]);
  });
});
