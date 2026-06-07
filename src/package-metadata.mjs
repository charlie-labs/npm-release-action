// SemVer 2.0.0, adapted from semver.org's recommended regular expression.
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export function parsePackageJson(text, source) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`Unable to parse ${source}: ${error.message}`);
  }
}

export function validateReleaseMetadata(pkg) {
  const failures = [];
  if (typeof pkg.name !== 'string' || pkg.name.trim() === '') {
    failures.push('package.json name must be a non-empty string');
  }
  const semverMatch = typeof pkg.version === 'string' ? SEMVER.exec(pkg.version) : null;
  if (!semverMatch) {
    failures.push('package.json version must be valid SemVer');
  }
  const repositoryPresent =
    (typeof pkg.repository === 'string' && pkg.repository.trim() !== '') ||
    (pkg.repository && typeof pkg.repository === 'object' && typeof pkg.repository.url === 'string' && pkg.repository.url.trim() !== '');
  if (!repositoryPresent) {
    failures.push('package.json repository must be present');
  }
  if (!pkg.publishConfig || !['public', 'restricted'].includes(pkg.publishConfig.access)) {
    failures.push('package.json publishConfig.access must be exactly "public" or "restricted"');
  }
  if (pkg.private === true) {
    failures.push('package.json private must not be true');
  }
  if (failures.length) {
    throw new Error(`Release metadata validation failed:\n- ${failures.join('\n- ')}`);
  }

  return {
    name: pkg.name,
    version: pkg.version,
    classification: semverMatch[4] ? 'prerelease' : 'stable',
    prerelease: Boolean(semverMatch[4]),
  };
}

export function isValidSemver(version) {
  return typeof version === 'string' && SEMVER.test(version);
}
