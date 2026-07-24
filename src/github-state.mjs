import { CommandError, runCommand } from './commands.mjs';

function parseIncludedResponse(stdout, stderr) {
  const combined = `${stdout}\n${stderr}`;
  const statuses = [...combined.matchAll(/^HTTP\/\S+\s+(\d{3})/gim)].map((match) => Number(match[1]));
  const status = statuses.at(-1);

  const normalized = stdout.replaceAll('\r\n', '\n');
  const boundaries = [...normalized.matchAll(/\n\n/g)].map((match) => match.index + 2);
  const body = boundaries.length ? normalized.slice(boundaries.at(-1)).trim() : normalized.trim();
  return { status, body };
}

function apiGet(endpoint, { absentAllowed = false } = {}) {
  const result = runCommand('gh', ['api', '--method', 'GET', '--include', endpoint], {
    allowFailure: true,
    quiet: true,
  });
  const response = parseIncludedResponse(result.stdout, result.stderr);

  if (result.status === 0 && response.status >= 200 && response.status < 300) {
    try {
      return JSON.parse(response.body);
    } catch (error) {
      throw new Error(`GitHub API returned invalid JSON for ${endpoint}: ${error.message}`);
    }
  }

  const explicit404 = response.status === 404 || /(?:HTTP|status(?: code)?)\D*404/i.test(`${result.stderr}\n${result.stdout}`);
  if (absentAllowed && explicit404) return null;

  throw new CommandError(`gh api --method GET --include ${endpoint}`, result);
}

export function readGitHubState({ apiUrl, repository, tag }) {
  const base = `${apiUrl.replace(/\/$/, '')}/repos/${repository}`;
  const encodedTag = encodeURIComponent(tag);
  const ref = apiGet(`${base}/git/ref/tags/${encodedTag}`, { absentAllowed: true });
  const release = apiGet(`${base}/releases/tags/${encodedTag}`, { absentAllowed: true });

  let tagCommit = null;
  let tagKind = null;
  if (ref) {
    let object = ref.object;
    tagKind = object?.type;
    const seen = new Set();
    while (object?.type === 'tag') {
      if (!object.sha || seen.has(object.sha)) throw new Error(`Unable to resolve annotated tag ${tag}`);
      seen.add(object.sha);
      const annotated = apiGet(`${base}/git/tags/${object.sha}`);
      object = annotated.object;
    }
    if (object?.type !== 'commit' || !object.sha) {
      throw new Error(`Tag ${tag} does not resolve to a commit`);
    }
    tagCommit = object.sha;
  }

  return { tagPresent: Boolean(ref), tagCommit, tagKind, releasePresent: Boolean(release), release };
}

export function assertAlignedState(state, expected) {
  if (state.tagPresent !== state.releasePresent) {
    throw new Error(`Conflicting GitHub state for ${expected.tag}: tag present=${state.tagPresent}, release present=${state.releasePresent}. Refusing to publish or repair.`);
  }
  if (!state.tagPresent) return 'new';

  const conflicts = [];
  if (state.tagCommit !== expected.sha) conflicts.push(`tag resolves to ${state.tagCommit}, expected ${expected.sha}`);
  if (state.release.tag_name !== expected.tag) conflicts.push(`release tag identity is ${JSON.stringify(state.release.tag_name)}, expected ${expected.tag}`);
  if (state.release.target_commitish !== expected.sha) conflicts.push(`release target is ${JSON.stringify(state.release.target_commitish)}, expected ${expected.sha}`);
  if (state.release.prerelease !== expected.prerelease) conflicts.push(`release prerelease=${state.release.prerelease}, expected ${expected.prerelease}`);
  if (state.release.draft === true) conflicts.push('release is a draft');

  if (conflicts.length) {
    throw new Error(`Conflicting GitHub state for ${expected.tag}:\n- ${conflicts.join('\n- ')}\nRefusing to publish or repair.`);
  }
  return 'aligned';
}
