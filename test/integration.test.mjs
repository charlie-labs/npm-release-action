import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '..');
const MAIN = join(ROOT, 'src/main.mjs');
const VALID = {
  name: '@example/widget',
  version: '1.2.3',
  repository: 'https://github.com/example/widget',
  publishConfig: { access: 'public' },
};

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function makeRepo(previousPackage, currentPackage, options = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'npm-release-action-'));
  git(cwd, ['init', '-q']);
  git(cwd, ['config', 'user.email', 'test@example.com']);
  git(cwd, ['config', 'user.name', 'Test']);
  if (!options.singleCommit) {
    if (previousPackage === null) {
      writeFileSync(join(cwd, 'README.md'), '# predecessor without package\n');
      git(cwd, ['add', 'README.md']);
    } else {
      writeFileSync(join(cwd, 'package.json'), `${JSON.stringify(previousPackage, null, 2)}\n`);
      git(cwd, ['add', 'package.json']);
    }
    git(cwd, ['commit', '-qm', 'previous']);
  }
  writeFileSync(join(cwd, 'package.json'), `${JSON.stringify(currentPackage, null, 2)}\n`);
  git(cwd, ['add', 'package.json']);
  git(cwd, ['commit', '--allow-empty', '-qm', 'current']);
  return { cwd, sha: git(cwd, ['rev-parse', 'HEAD']) };
}

function runScenario(options = {}) {
  const previousPackage = Object.hasOwn(options, 'previousPackage') ? options.previousPackage : { ...VALID, version: '1.2.2' };
  const currentPackage = options.currentPackage || VALID;
  const { cwd, sha } = makeRepo(previousPackage, currentPackage, options);
  if (options.checkedOutVersion) {
    writeFileSync(join(cwd, 'package.json'), `${JSON.stringify({ ...currentPackage, version: options.checkedOutVersion }, null, 2)}\n`);
  }
  const bin = join(cwd, 'fake-bin');
  mkdirSync(bin);
  for (const name of ['npm', 'gh']) {
    copyFileSync(join(ROOT, 'test/fakes', name), join(bin, name));
    chmodSync(join(bin, name), 0o755);
  }
  const ledger = join(cwd, 'ledger.jsonl');
  const summary = join(cwd, 'summary.md');
  writeFileSync(ledger, '');
  writeFileSync(summary, '');
  const version = currentPackage.version;
  const prerelease = typeof version === 'string' && version.includes('-');
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    COMMAND_LEDGER: ledger,
    GITHUB_SHA: options.sha || sha,
    GITHUB_REPOSITORY: 'example/widget',
    GITHUB_API_URL: 'https://api.github.test',
    GITHUB_STEP_SUMMARY: summary,
    GH_TOKEN: 'github-token-for-fake-only',
    NPM_TOKEN: 'must-not-reach-npm',
    NODE_AUTH_TOKEN: 'must-not-reach-npm',
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example/token',
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'oidc-request-token-for-fake-only',
    EXPECTED_SHA: sha,
    EXPECTED_TAG: `v${version}`,
    EXPECTED_PRERELEASE: String(prerelease),
    FAKE_GH_TAG: options.tagState || 'absent',
    FAKE_GH_RELEASE: options.releaseState || 'absent',
    FAKE_NPM_MODE: options.npmMode || 'success',
    FAKE_RELEASE_CREATE: options.releaseCreate || 'success',
    FAKE_GH_API_FAILURE: options.apiFailure ? '1' : '0',
  };
  const result = spawnSync(process.execPath, [MAIN], { cwd, env, encoding: 'utf8' });
  const entries = readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  return { ...result, cwd, sha, entries, summary: readFileSync(summary, 'utf8') };
}

function npmEntries(result, operation) {
  return result.entries.filter((entry) => entry.command === 'npm' && entry.args[0] === operation);
}

function releaseEntries(result) {
  return result.entries.filter((entry) => entry.command === 'gh' && entry.args[0] === 'release');
}

test('unchanged version succeeds before metadata validation and commands', () => {
  const invalidButUnchanged = { version: 'not-semver', private: true };
  const result = runScenario({ previousPackage: invalidButUnchanged, currentPackage: invalidButUnchanged });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.entries.length, 0);
  assert.match(result.stdout, /Version unchanged/);
  assert.match(result.summary, /not evaluated \(version unchanged\)/);
  assert.match(result.summary, /no release work performed/);
});

test('stable release packs, publishes once without a tag flag, then creates release', () => {
  const result = runScenario();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(npmEntries(result, 'publish').length, 1);
  assert.deepEqual(npmEntries(result, 'publish')[0].args, ['publish', '--registry=https://registry.npmjs.org']);
  assert.deepEqual(releaseEntries(result)[0].args.slice(0, 3), ['release', 'create', 'v1.2.3']);
  const order = result.entries.map((entry) => `${entry.command}:${entry.args[0]}:${entry.args[1] || ''}`);
  assert.deepEqual(order, ['gh:api:--method', 'gh:api:--method', 'npm:pack:--dry-run', 'npm:publish:--registry=https://registry.npmjs.org', 'gh:release:create']);
  assert.match(result.summary, /Classification: stable/);
  assert.match(result.summary, /success: published/);
});

test('prerelease publishes with next and creates a prerelease', () => {
  const result = runScenario({ currentPackage: { ...VALID, version: '2.0.0-rc.1' } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(npmEntries(result, 'publish')[0].args, ['publish', '--registry=https://registry.npmjs.org', '--tag', 'next']);
  assert.equal(releaseEntries(result)[0].args.at(-1), '--prerelease');
  assert.match(result.summary, /Classification: prerelease/);
});

for (const [label, patch, message] of [
  ['empty name', { name: '' }, /name must be a non-empty/],
  ['invalid SemVer', { version: 'v1.2.3' }, /valid SemVer/],
  ['missing repository', { repository: undefined }, /repository must be present/],
  ['invalid access', { publishConfig: { access: 'private' } }, /publishConfig.access/],
  ['private package', { private: true }, /private must not be true/],
]) {
  test(`invalid changed metadata fails before GitHub or npm: ${label}`, () => {
    const current = { ...VALID, ...patch };
    if (patch.repository === undefined) delete current.repository;
    const result = runScenario({ currentPackage: current });
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.equal(result.entries.length, 0);
  });
}

test('aligned lightweight tag and release are a successful npm-free no-op', () => {
  const result = runScenario({ tagState: 'lightweight', releaseState: 'aligned' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(npmEntries(result, 'publish').length, 0);
  assert.equal(releaseEntries(result).length, 0);
  assert.match(result.summary, /already exist; npm not invoked/);
});

test('aligned annotated tag and release are supported', () => {
  const result = runScenario({ tagState: 'annotated', releaseState: 'aligned' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.entries.filter((entry) => entry.command === 'gh' && entry.args.at(-1).includes('/git/tags/')).length, 1);
  assert.equal(npmEntries(result, 'publish').length, 0);
});

for (const [label, options, message] of [
  ['tag at wrong commit', { tagState: 'wrong', releaseState: 'aligned' }, /tag resolves to/],
  ['only tag', { tagState: 'lightweight', releaseState: 'absent' }, /tag present=true, release present=false/],
  ['only release', { tagState: 'absent', releaseState: 'aligned' }, /tag present=false, release present=true/],
  ['release identity conflict', { tagState: 'lightweight', releaseState: 'identity' }, /release tag identity/],
  ['prerelease mismatch', { tagState: 'lightweight', releaseState: 'prerelease-mismatch' }, /release prerelease=/],
]) {
  test(`${label} fails closed before npm`, () => {
    const result = runScenario(options);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.equal(npmEntries(result, 'pack').length, 0);
    assert.equal(npmEntries(result, 'publish').length, 0);
  });
}

test('GitHub API failures are not treated as absent resources', () => {
  const result = runScenario({ apiFailure: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /simulated API outage/);
  assert.equal(npmEntries(result, 'pack').length, 0);
});

test('pack failure prevents publication and release creation', () => {
  const result = runScenario({ npmMode: 'pack-fail' });
  assert.equal(result.status, 1);
  assert.equal(npmEntries(result, 'pack').length, 1);
  assert.equal(npmEntries(result, 'publish').length, 0);
  assert.equal(releaseEntries(result).length, 0);
});

test('generic publish failure is not retried and prevents release creation', () => {
  const result = runScenario({ npmMode: 'publish-fail' });
  assert.equal(result.status, 1);
  assert.equal(npmEntries(result, 'publish').length, 1);
  assert.equal(releaseEntries(result).length, 0);
  assert.match(result.summary, /failed:/);
});

test('immutable existing-version failure warns against blind retry', () => {
  const result = runScenario({ npmMode: 'immutable' });
  assert.equal(result.status, 1);
  assert.equal(npmEntries(result, 'publish').length, 1);
  assert.equal(releaseEntries(result).length, 0);
  assert.match(`${result.stderr}\n${result.summary}`, /Do not blindly retry/);
  assert.match(result.summary, /non-idempotent/);
});

test('release creation failure prints exact stable recovery command after one publish', () => {
  const result = runScenario({ releaseCreate: 'fail' });
  assert.equal(result.status, 1);
  assert.equal(npmEntries(result, 'publish').length, 1);
  assert.equal(releaseEntries(result).length, 1);
  const command = `gh "release" "create" "v1.2.3" "--target" "${result.sha}" "--generate-notes"`;
  assert.match(result.stderr, new RegExp(command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.ok(result.summary.includes(command));
  assert.match(result.summary, /npm publication succeeded/);
});

test('prerelease recovery command preserves the prerelease flag', () => {
  const result = runScenario({ currentPackage: { ...VALID, version: '2.0.0-beta.2' }, releaseCreate: 'fail' });
  assert.equal(result.status, 1);
  assert.match(result.summary, /"--prerelease"/);
});

test('npm subprocess cannot consume NPM_TOKEN or NODE_AUTH_TOKEN', () => {
  const result = runScenario();
  assert.equal(result.status, 0, result.stderr);
  for (const entry of result.entries.filter((item) => item.command === 'npm')) {
    assert.equal(entry.npmTokenPresent, false);
    assert.equal(entry.nodeAuthTokenPresent, false);
    assert.equal(entry.userconfig, '/dev/null');
    assert.equal(entry.oidcRequestUrlPresent, true);
    assert.equal(entry.oidcRequestTokenPresent, true);
  }
});


test('missing predecessor fails instead of inferring a first publication', () => {
  const result = runScenario({ singleCommit: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Predecessor .* is unavailable; refusing to infer a first publication/);
  assert.equal(result.entries.length, 0);
});

test('missing predecessor package.json fails clearly', () => {
  const result = runScenario({ previousPackage: null });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Root package.json is unavailable at/);
  assert.equal(result.entries.length, 0);
});


test('checked-out package version must match the package at GITHUB_SHA', () => {
  const result = runScenario({ checkedOutVersion: '9.9.9' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Checked-out package.json version 9.9.9 does not match GITHUB_SHA version 1.2.3/);
  assert.equal(result.entries.length, 0);
});

test('checked-out HEAD must equal GITHUB_SHA', () => {
  const result = runScenario({ sha: 'f'.repeat(40) });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /does not match GITHUB_SHA/);
  assert.equal(result.entries.length, 0);
});
