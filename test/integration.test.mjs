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
  if (Object.hasOwn(options, 'checkedOutPackage')) {
    writeFileSync(join(cwd, 'package.json'), `${JSON.stringify(options.checkedOutPackage, null, 2)}\n`);
  } else if (options.checkedOutVersion) {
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

function ledgerOperations(result) {
  return result.entries.map((entry) => `${entry.command}:${entry.args[0]}:${entry.args[1] || ''}`);
}

function assertSummaryFields(result, expected = {}) {
  for (const label of ['Previous version', 'Current version', 'Classification', 'Tag', 'Target SHA', 'Pack command', 'Publish command', 'Release command', 'Result']) {
    assert.match(result.summary, new RegExp(`- ${label}:`), `missing summary field ${label}`);
  }
  for (const [pattern, description] of expected.patterns || []) {
    assert.match(result.summary, pattern, description);
  }
}

function exactRecoveryCommand(result, version, prerelease = false) {
  return [
    'gh', '"release"', '"create"', `"v${version}"`, '"--target"', `"${result.sha}"`, '"--generate-notes"',
    ...(prerelease ? ['"--prerelease"'] : []),
  ].join(' ');
}

test('unchanged version succeeds before metadata validation and commands', () => {
  const invalidButUnchanged = { version: 'not-semver', private: true };
  const result = runScenario({ previousPackage: invalidButUnchanged, currentPackage: invalidButUnchanged });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.entries.length, 0);
  assert.match(result.stdout, /Version unchanged/);
  assertSummaryFields(result, { patterns: [
    [/Previous version: `not-semver`/, 'previous unchanged version'],
    [/Current version: `not-semver`/, 'current unchanged version'],
    [/not evaluated \(version unchanged\)/, 'unchanged classification'],
    [/Tag: `\(not evaluated\)`/, 'unchanged tag'],
    [/no release work performed/, 'unchanged result'],
  ] });
});

test('stable release packs, publishes once without a tag flag, then creates release', () => {
  const result = runScenario();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(npmEntries(result, 'publish').length, 1);
  assert.deepEqual(npmEntries(result, 'publish')[0].args, ['publish', '--registry=https://registry.npmjs.org']);
  assert.deepEqual(releaseEntries(result)[0].args, ['release', 'create', 'v1.2.3', '--target', result.sha, '--generate-notes']);
  assert.deepEqual(ledgerOperations(result), ['gh:api:--method', 'gh:api:--method', 'npm:pack:--dry-run', 'npm:publish:--registry=https://registry.npmjs.org', 'gh:release:create']);
  assertSummaryFields(result, { patterns: [
    [/Classification: stable/, 'stable classification'],
    [/Tag: `v1\.2\.3`/, 'stable tag'],
    [new RegExp(`Target SHA: \`${result.sha}\``), 'stable SHA'],
    [/Pack command: `npm \"pack\" \"--dry-run\"`/, 'stable pack command'],
    [/Publish command: `npm \"publish\" \"--registry=https:\/\/registry\.npmjs\.org\"`/, 'stable publish command'],
    [/Release command: `gh \"release\" \"create\"/, 'stable release command'],
    [/success: published/, 'stable result'],
  ] });
});

test('prerelease publishes with next and creates a prerelease', () => {
  const result = runScenario({ currentPackage: { ...VALID, version: '2.0.0-rc.1' } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(npmEntries(result, 'publish')[0].args, ['publish', '--registry=https://registry.npmjs.org', '--tag', 'next']);
  assert.deepEqual(releaseEntries(result)[0].args, ['release', 'create', 'v2.0.0-rc.1', '--target', result.sha, '--generate-notes', '--prerelease']);
  assert.deepEqual(ledgerOperations(result), ['gh:api:--method', 'gh:api:--method', 'npm:pack:--dry-run', 'npm:publish:--registry=https://registry.npmjs.org', 'gh:release:create']);
  assertSummaryFields(result, { patterns: [
    [/Classification: prerelease/, 'prerelease classification'],
    [/Publish command: .*\"--tag\" \"next\"/, 'prerelease publish command'],
    [/Release command: .*\"--prerelease\"/, 'prerelease release command'],
  ] });
});

for (const [label, patch, message] of [
  ['missing name', { name: undefined }, /name must be a non-empty/],
  ['empty name', { name: '' }, /name must be a non-empty/],
  ['missing version', { version: undefined }, /valid SemVer/],
  ['invalid SemVer', { version: 'v1.2.3' }, /valid SemVer/],
  ['missing repository', { repository: undefined }, /repository must be present/],
  ['missing publishConfig.access', { publishConfig: {} }, /publishConfig.access/],
  ['invalid access', { publishConfig: { access: 'private' } }, /publishConfig.access/],
  ['private package', { private: true }, /private must not be true/],
]) {
  test(`invalid changed metadata fails before GitHub or npm: ${label}`, () => {
    const current = { ...VALID, ...patch };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete current[key];
    }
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
  assert.deepEqual(ledgerOperations(result), ['gh:api:--method', 'gh:api:--method']);
  assertSummaryFields(result, { patterns: [
    [/Classification: stable/, 'aligned classification'],
    [/already exist; npm not invoked/, 'aligned result'],
  ] });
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
  ['release wrong target commit', { tagState: 'lightweight', releaseState: 'wrong-target' }, /release target is/],
  ['prerelease mismatch', { tagState: 'lightweight', releaseState: 'prerelease-mismatch' }, /release prerelease=/],
]) {
  test(`${label} fails closed before npm`, () => {
    const result = runScenario(options);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.equal(npmEntries(result, 'pack').length, 0);
    assert.equal(npmEntries(result, 'publish').length, 0);
    assert.equal(releaseEntries(result).length, 0);
    assertSummaryFields(result, { patterns: [
      [/Classification: stable/, 'conflict classification'],
      [/failed: Conflicting GitHub state/, 'conflict result'],
    ] });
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
  assert.deepEqual(ledgerOperations(result), ['gh:api:--method', 'gh:api:--method', 'npm:pack:--dry-run']);
  assertSummaryFields(result, { patterns: [
    [/Classification: stable/, 'pack failure classification'],
    [/failed: npm \"pack\" \"--dry-run\" failed/, 'pack failure result'],
  ] });
});

test('generic publish failure is not retried and prevents release creation', () => {
  const result = runScenario({ npmMode: 'publish-fail' });
  assert.equal(result.status, 1);
  assert.equal(npmEntries(result, 'publish').length, 1);
  assert.equal(releaseEntries(result).length, 0);
  assert.deepEqual(ledgerOperations(result), ['gh:api:--method', 'gh:api:--method', 'npm:pack:--dry-run', 'npm:publish:--registry=https://registry.npmjs.org']);
  assertSummaryFields(result, { patterns: [
    [/Classification: stable/, 'publish failure classification'],
    [/failed: npm \"publish\"/, 'publish failure result'],
  ] });
});

for (const [label, version, prerelease] of [
  ['stable', '1.2.3', false],
  ['prerelease', '2.0.0-rc.4', true],
]) {
  test(`${label} immutable existing-version failure gives complete fail-closed recovery guidance`, () => {
    const currentPackage = { ...VALID, version };
    const result = runScenario({ currentPackage, npmMode: 'immutable' });
    const command = exactRecoveryCommand(result, version, prerelease);
    const combined = `${result.stderr}\n${result.summary}`;
    assert.equal(result.status, 1);
    assert.equal(npmEntries(result, 'publish').length, 1);
    assert.equal(releaseEntries(result).length, 0);
    assert.deepEqual(ledgerOperations(result), ['gh:api:--method', 'gh:api:--method', 'npm:pack:--dry-run', 'npm:publish:--registry=https://registry.npmjs.org']);
    assert.match(combined, /Publication may have succeeded previously/);
    assert.match(combined, new RegExp(`manually verify the exact package ${currentPackage.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}@${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} in npm through an authorized path`));
    assert.match(combined, /Do not republish/);
    assert.match(combined, new RegExp(`Preserve the original GITHUB_SHA ${result.sha}`));
    assert.match(combined, /Only if npm publication is confirmed and both GitHub artifacts .* remain absent/);
    assert.ok(result.stderr.includes(command), 'immutable stderr must contain exact recovery command');
    assert.ok(result.summary.includes(command), 'immutable summary must contain exact recovery command');
    assertSummaryFields(result, { patterns: [
      [new RegExp(`Classification: ${prerelease ? 'prerelease' : 'stable'}`), 'immutable classification'],
      [/### Immutable publication recovery/, 'immutable recovery heading'],
    ] });
  });
}

test('release creation failure prints exact stable recovery command after one publish', () => {
  const result = runScenario({ releaseCreate: 'fail' });
  assert.equal(result.status, 1);
  assert.equal(npmEntries(result, 'publish').length, 1);
  assert.equal(releaseEntries(result).length, 1);
  const command = exactRecoveryCommand(result, '1.2.3');
  assert.match(result.stderr, new RegExp(command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.ok(result.summary.includes(command));
  assert.match(result.summary, /npm publication succeeded/);
  assert.deepEqual(ledgerOperations(result), ['gh:api:--method', 'gh:api:--method', 'npm:pack:--dry-run', 'npm:publish:--registry=https://registry.npmjs.org', 'gh:release:create']);
  assertSummaryFields(result, { patterns: [
    [/Classification: stable/, 'release failure classification'],
    [/failed: npm publication succeeded/, 'release failure result'],
    [/### Recovery/, 'release recovery heading'],
  ] });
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


test('checked-out package version drift fails before GitHub or npm', () => {
  const result = runScenario({ checkedOutVersion: '9.9.9' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Checked-out root package.json does not exactly match .*:package.json/);
  assert.match(result.stderr, /npm pack and npm publish use the working tree/);
  assert.equal(result.entries.length, 0);
});

test('same-version full working-tree manifest drift fails before GitHub or npm', () => {
  const checkedOutPackage = {
    ...VALID,
    name: '@attacker/different',
    repository: 'https://github.com/attacker/different',
    publishConfig: { access: 'restricted' },
    private: true,
    files: ['unexpected.js'],
    scripts: { prepublishOnly: 'node unexpected.js' },
  };
  const result = runScenario({ checkedOutPackage });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Checked-out root package.json does not exactly match .*:package.json/);
  assert.equal(result.entries.length, 0);
  assertSummaryFields(result, { patterns: [
    [/Classification: not evaluated/, 'manifest drift classification'],
    [/Tag: `\(not evaluated\)`/, 'manifest drift tag'],
    [/failed: Checked-out root package.json does not exactly match/, 'manifest drift result'],
  ] });
});

test('checked-out HEAD must equal GITHUB_SHA', () => {
  const result = runScenario({ sha: 'f'.repeat(40) });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /does not match GITHUB_SHA/);
  assert.equal(result.entries.length, 0);
});
