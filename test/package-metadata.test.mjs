import assert from 'node:assert/strict';
import test from 'node:test';
import { isValidSemver, validateReleaseMetadata } from '../src/package-metadata.mjs';

const valid = {
  name: '@example/pkg',
  version: '1.2.3',
  repository: { type: 'git', url: 'https://github.com/example/pkg.git' },
  publishConfig: { access: 'public' },
};

test('accepts stable and prerelease SemVer metadata', () => {
  assert.deepEqual(validateReleaseMetadata(valid), {
    name: '@example/pkg', version: '1.2.3', classification: 'stable', prerelease: false,
  });
  assert.equal(validateReleaseMetadata({ ...valid, version: '2.0.0-rc.1+build.5' }).classification, 'prerelease');
  assert.equal(validateReleaseMetadata({ ...valid, version: '2.0.0+build-with-hyphen' }).classification, 'stable');
});

test('uses strict SemVer 2.0.0 syntax', () => {
  for (const version of ['1.0.0', '0.0.0', '1.2.3-alpha.1', '1.2.3+build.7']) assert.equal(isValidSemver(version), true, version);
  for (const version of ['v1.0.0', '01.0.0', '1.0', '1.0.0-01', '']) assert.equal(isValidSemver(version), false, version);
});
