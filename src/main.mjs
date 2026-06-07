#!/usr/bin/env node
import { readFileSync, appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { commandShape, CommandError, runCommand } from './commands.mjs';
import { assertAlignedState, readGitHubState } from './github-state.mjs';
import { parsePackageJson, validateReleaseMetadata } from './package-metadata.mjs';

const IMMUTABLE_PATTERNS = [
  /cannot publish over (?:the )?previously published/i,
  /previously published version/i,
  /EPUBLISHCONFLICT/i,
  /forbidden.*version.*already exists/i,
];

function requiredEnv(name, env) {
  if (!env[name]) throw new Error(`${name} is required`);
  return env[name];
}

function gitText(args) {
  const result = runCommand('git', args, { quiet: true });
  return result.stdout.trim();
}

function packageAt(revision) {
  let text;
  try {
    text = gitText(['show', `${revision}:package.json`]);
  } catch (error) {
    throw new Error(`Root package.json is unavailable at ${revision}: ${error.message}`);
  }
  return parsePackageJson(text, `root package.json at ${revision}`);
}

function npmEnvironment(env) {
  const clean = { ...env, NPM_CONFIG_USERCONFIG: '/dev/null' };
  delete clean.NPM_TOKEN;
  delete clean.NODE_AUTH_TOKEN;
  return clean;
}

function formatVersion(value) {
  return typeof value === 'string' && value !== '' ? value : '(missing)';
}

function writeSummary(path, state) {
  if (!path) return;
  const lines = [
    '## Canonical npm release',
    '',
    `- Previous version: \`${formatVersion(state.previousVersion)}\``,
    `- Current version: \`${formatVersion(state.currentVersion)}\``,
    `- Classification: ${state.classification}`,
    `- Tag: \`${state.tag || '(not evaluated)'}\``,
    `- Target SHA: \`${state.sha || '(not evaluated)'}\``,
    `- Pack command: \`${state.packCommand || '(not run)'}\``,
    `- Publish command: \`${state.publishCommand || '(not run)'}\``,
    `- Release command: \`${state.releaseCommand || '(not run)'}\``,
    `- Result: **${state.result}**`,
  ];
  if (state.recoveryGuidance) {
    lines.push('', `### ${state.recoveryTitle || 'Recovery'}`, '', state.recoveryGuidance);
    if (state.recoveryCommand) lines.push('', '```sh', state.recoveryCommand, '```');
  }
  if (state.warning) lines.push('', `> ${state.warning}`);
  appendFileSync(path, `${lines.join('\n')}\n`);
}

export function executeRelease(env = process.env) {
  const summary = {
    previousVersion: undefined,
    currentVersion: undefined,
    classification: 'not evaluated',
    tag: undefined,
    sha: env.GITHUB_SHA,
    packCommand: undefined,
    publishCommand: undefined,
    releaseCommand: undefined,
    result: 'failed',
    recoveryTitle: undefined,
    recoveryGuidance: undefined,
    recoveryCommand: undefined,
    warning: undefined,
  };

  try {
    const sha = requiredEnv('GITHUB_SHA', env);
    const head = gitText(['rev-parse', 'HEAD']);
    if (head !== sha) throw new Error(`Checked out HEAD ${head} does not match GITHUB_SHA ${sha}`);

    let predecessor;
    try {
      predecessor = gitText(['rev-parse', `${sha}^`]);
    } catch (error) {
      throw new Error(`Predecessor ${sha}^ is unavailable; refusing to infer a first publication`);
    }

    const previousPackage = packageAt(predecessor);
    const currentPackage = packageAt(sha);
    summary.previousVersion = previousPackage.version;
    summary.currentVersion = currentPackage.version;

    if (previousPackage.version === currentPackage.version) {
      summary.classification = 'not evaluated (version unchanged)';
      summary.result = 'success: version unchanged; no release work performed';
      console.log(`Version unchanged (${formatVersion(currentPackage.version)}); skipping metadata validation and all release operations.`);
      return summary;
    }

    const checkedOutPackage = parsePackageJson(readFileSync('package.json', 'utf8'), 'checked-out root package.json');
    if (!isDeepStrictEqual(checkedOutPackage, currentPackage)) {
      throw new Error(`Checked-out root package.json does not exactly match ${sha}:package.json; refusing to run GitHub or npm commands because npm pack and npm publish use the working tree`);
    }

    const repository = requiredEnv('GITHUB_REPOSITORY', env);
    const apiUrl = requiredEnv('GITHUB_API_URL', env);
    requiredEnv('GH_TOKEN', env);

    const metadata = validateReleaseMetadata(currentPackage);
    const tag = `v${metadata.version}`;
    summary.classification = metadata.classification;
    summary.tag = tag;

    const publishArgs = ['publish', '--registry=https://registry.npmjs.org'];
    const releaseArgs = ['release', 'create', tag, '--target', sha, '--generate-notes'];
    if (metadata.prerelease) {
      publishArgs.push('--tag', 'next');
      releaseArgs.push('--prerelease');
    }
    summary.packCommand = commandShape('npm', ['pack', '--dry-run']);
    summary.publishCommand = commandShape('npm', publishArgs);
    summary.releaseCommand = commandShape('gh', releaseArgs);

    console.log(`Release candidate: ${metadata.name}@${metadata.version} (${metadata.classification}), tag ${tag}, target ${sha}`);
    console.log(`Publish command: ${summary.publishCommand}`);
    console.log(`Release command: ${summary.releaseCommand}`);

    const githubState = readGitHubState({ apiUrl, repository, tag });
    const stateKind = assertAlignedState(githubState, { tag, sha, prerelease: metadata.prerelease });
    if (stateKind === 'aligned') {
      summary.result = 'success: matching tag and GitHub Release already exist; npm not invoked';
      console.log(`Tag and Release for ${tag} are already aligned at ${sha}; nothing to do.`);
      return summary;
    }

    const npmEnv = npmEnvironment(env);
    runCommand('npm', ['pack', '--dry-run'], { env: npmEnv });

    const publish = runCommand('npm', publishArgs, { env: npmEnv, allowFailure: true });
    if (publish.status !== 0) {
      const output = `${publish.stdout}\n${publish.stderr}`;
      if (IMMUTABLE_PATTERNS.some((pattern) => pattern.test(output))) {
        const recovery = commandShape('gh', releaseArgs);
        summary.recoveryTitle = 'Immutable publication recovery';
        summary.recoveryGuidance = [
          `npm reports that ${metadata.name}@${metadata.version} is already published or immutable. Publication may have succeeded previously.`,
          `An authorized operator must manually verify the exact package ${metadata.name}@${metadata.version} in npm through an authorized path.`,
          `Do not republish ${metadata.name}@${metadata.version}. Preserve the original GITHUB_SHA ${sha}.`,
          `Only if npm publication is confirmed and both GitHub artifacts for ${tag} remain absent, execute exactly this recovery command for the original tag and SHA; do not substitute another commit:`,
        ].join('\n');
        summary.recoveryCommand = recovery;
        throw new Error(`${summary.recoveryGuidance}\n${recovery}\n${publish.stderr.trim() || publish.stdout.trim()}`);
      }
      throw new CommandError(summary.publishCommand, publish);
    }

    const release = runCommand('gh', releaseArgs, { env, allowFailure: true });
    if (release.status !== 0) {
      const recovery = commandShape('gh', releaseArgs);
      summary.recoveryTitle = 'Recovery';
      summary.recoveryGuidance = 'npm publication succeeded but GitHub Release creation failed. After confirming GitHub has no conflicting tag or Release, run exactly:';
      summary.recoveryCommand = recovery;
      throw new Error(`npm publication succeeded, but GitHub Release creation failed. Run this exact recovery command once the GitHub problem is fixed:\n${recovery}\n${release.stderr.trim() || release.stdout.trim()}`);
    }

    summary.result = `success: published ${metadata.name}@${metadata.version} and created ${tag}`;
    return summary;
  } catch (error) {
    summary.result = `failed: ${error.message}`;
    throw Object.assign(error, { releaseSummary: summary });
  }
}

export function main(env = process.env) {
  let summary;
  try {
    summary = executeRelease(env);
    console.log(summary.result);
    return 0;
  } catch (error) {
    summary = error.releaseSummary || { result: `failed: ${error.message}`, classification: 'not evaluated', sha: env.GITHUB_SHA };
    console.error(`ERROR: ${error.message}`);
    return 1;
  } finally {
    try {
      writeSummary(env.GITHUB_STEP_SUMMARY, summary || { result: 'failed before summary initialization', classification: 'not evaluated', sha: env.GITHUB_SHA });
    } catch (error) {
      console.error(`ERROR: unable to write GITHUB_STEP_SUMMARY: ${error.message}`);
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
