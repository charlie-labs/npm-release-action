import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

const root = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(join(root, path), 'utf8');

function sourceText() {
  return readdirSync(join(root, 'src')).filter((name) => name.endsWith('.mjs')).map((name) => read(`src/${name}`)).join('\n');
}

test('composite action exposes no token input and maps only github.token to GH_TOKEN', () => {
  const action = read('action.yml');
  assert.doesNotMatch(action, /^inputs:/m);
  assert.doesNotMatch(action, /NPM_TOKEN|NODE_AUTH_TOKEN/);
  assert.match(action, /GH_TOKEN: \$\{\{ github\.token \}\}/);
});

test('implementation contains one direct publish call and no npm reconciliation commands', () => {
  const source = sourceText();
  assert.equal((source.match(/runCommand\('npm', publishArgs/g) || []).length, 1);
  assert.doesNotMatch(source, /\bnpm\s+(view|access|dist-tag)\b/);
  assert.doesNotMatch(source, /\['(?:view|access|dist-tag)'/);
  assert.match(source, /delete clean\.NPM_TOKEN/);
  assert.match(source, /delete clean\.NODE_AUTH_TOKEN/);
  assert.match(source, /shell: false/);
});

test('CI is read-only, lacks id-token permission, pins actions, and installs command guards', () => {
  const workflow = read('.github/workflows/ci.yml');
  assert.match(workflow, /permissions:\n  contents: read/);
  assert.doesNotMatch(workflow, /id-token:\s*write/);
  assert.match(workflow, /test\/ci-guard-bin/);
  for (const line of workflow.split('\n').filter((value) => value.trim().startsWith('uses:'))) {
    assert.match(line, /@[0-9a-f]{40}(?:\s|$)/, line);
  }
});

test('consumer example is visibly blocked until its bootstrap pin and checks are replaced', () => {
  const example = read('examples/release.yml');
  assert.match(example, /intentionally non-runnable/);
  assert.match(example, /exit 1/);
  assert.match(example, /@0{40}/);
  assert.match(example, /contents: write/);
  assert.match(example, /id-token: write/);
  assert.match(example, /fetch-depth: 0/);
});
