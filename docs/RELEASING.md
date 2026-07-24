# Canonical npm release guide

This is the canonical release process for repositories that consume `charlie-labs/npm-release-action`. Release correctness depends on package impact, reviewed metadata, npm Trusted Publishing, and the exact merge commit—not on commit-message prefixes.

## 1. Choose the version from package impact

Select SemVer based on the user-visible package change:

- **Patch** (`1.2.3` → `1.2.4`): backward-compatible fixes and internal changes with no new public contract.
- **Minor** (`1.2.3` → `1.3.0`): backward-compatible public capabilities.
- **Major** (`1.2.3` → `2.0.0`): breaking public behavior, API, runtime, or support changes.
- **Prerelease** (`2.0.0-rc.1`): intentionally non-stable validation of a future release.

Conventional-commit labels such as `fix:` or `feat:` may help reviewers, but they never determine the release version. Review package behavior and compatibility directly.

Stable versions use npm's `latest` dist-tag and a normal GitHub Release. SemVer prereleases use npm's `next` dist-tag and a GitHub prerelease.

## 2. Prepare the release PR

A release PR must:

1. Change the root `package.json` version to the intended, never-before-published SemVer.
2. Keep `name` non-empty and `repository` present.
3. Set `publishConfig.access` exactly to the package's intended `public` or `restricted` visibility.
4. Ensure `private` is not `true`.
5. Update lockfiles, generated files, changelog/release notes, and compatibility documentation required by that repository.
6. Describe the package impact and why the chosen SemVer level is correct.
7. State whether the result is stable (`latest`) or prerelease (`next`).
8. Include the repository's normal install, lint, typecheck, test, build, and package-content checks.

The release PR body must include this explicit checklist:

- **Proposed version:** the exact package version that will be present in the merged root `package.json`.
- **User-facing changes:** a concrete summary of behavior, API, compatibility, or package-content changes visible to consumers.
- **SemVer rationale:** why those changes require this exact patch, minor, major, or prerelease increment.
- **Checks and results:** each install, lint, typecheck, test, build, and `npm pack --dry-run` check performed, with its result.

The release PR must not publish. Publication happens only from the reviewed consumer workflow after merge.

## 3. Inspect the package locally

Local inspection is non-publishing and may be performed before merge:

```sh
npm pack --dry-run
```

Review the package name, version, file list, entry points, declarations, license, README, and excluded secrets/build artifacts. If deeper inspection is needed, create a local tarball without publishing, inspect it, and delete it afterward:

```sh
npm pack
npm exec -- tar -tf ./<name>-<version>.tgz
rm ./<name>-<version>.tgz
```

Do not run `npm publish` from a pull request, developer machine, ad hoc workflow, or manual emergency shell. Do not create the release tag early. Do not repair npm dist-tags or GitHub artifacts to make a failed run appear consistent.

## 4. Trusted Publisher and workflow contract

The consumer must configure npm Trusted Publishing with an exact match for:

- GitHub owner;
- repository;
- workflow filename;
- GitHub environment, if one is used.

A package's `repository` metadata is required but is not an authentication control and need not be URL-equal to the workflow repository. npm's Trusted Publisher configuration performs the exact-match check.

The release job must run on a GitHub-hosted Linux runner with Node.js 22.14.0 or newer and npm 11.5.1 or newer. Grant only:

```yaml
permissions:
  contents: write
  id-token: write
```

`id-token: write` enables npm OIDC. `contents: write` permits the GitHub Release and tag. Do not configure `NPM_TOKEN`, `NODE_AUTH_TOKEN`, or registry reconciliation credentials.

The workflow must check out full history (`fetch-depth: 0`) so `GITHUB_SHA^` and both package manifests are available. It must run repository-owned install/check/build steps before invoking the shared action.

## 5. Merge and monitor

After approval:

1. Merge the release PR using the repository's normal policy.
2. Record the exact 40-character merge SHA.
3. Watch the release workflow for that SHA.
4. Confirm the action reports the expected previous/current version and stable/prerelease classification.
5. Confirm preflight completed before pack/publish.
6. Confirm exactly one publish attempt occurred.
7. Confirm the GitHub Release targets the recorded merge SHA.

An unchanged root version is an intentional successful no-op. A missing predecessor or missing package manifest is a hard failure; it is never interpreted as a first publication.

## 6. Verify the completed release

After a successful run, independently verify:

- the npm package/version exists under the expected package name;
- a stable version is on `latest`, or a prerelease is on `next`;
- tag `v<version>` exists and resolves to the recorded merge SHA (lightweight or annotated tags are acceptable);
- the GitHub Release uses that tag and exact target SHA;
- the GitHub Release prerelease flag matches the SemVer classification;
- generated notes and package contents are reasonable.

Verification is an operator activity after the action finishes. The action intentionally never calls `npm view`, `npm access`, `npm dist-tag`, or npm reconciliation APIs.

## 7. Ambiguous publication and recovery

### npm failure or unknown npm outcome

Publication is non-idempotent. The action performs one direct `npm publish` and never retries. If npm reports an existing/immutable version, or the runner loses contact during publication:

1. Stop. Do not rerun blindly.
2. Preserve the failed workflow URL, merge SHA, package name/version, and npm output.
3. Have an authorized operator inspect npm and GitHub state independently.
4. If publication definitely did not occur and both GitHub artifacts remain absent, decide explicitly whether a controlled rerun is safe.
5. If publication occurred but GitHub artifacts do not exist, use the release-creation recovery procedure below.
6. If state cannot be proven, escalate rather than publishing a second time or changing dist-tags ad hoc.

Never delete/move a tag, delete/recreate a Release, or reuse a version to force reconciliation.

### GitHub Release creation failed after npm succeeded

The action prints an exact command containing the version tag, merge SHA, and `--prerelease` when required. After confirming npm publication succeeded and GitHub has neither conflicting tag nor Release, run that command exactly with authorized GitHub credentials. Example shape:

```sh
gh release create "v1.2.3" --target "<40-character-merge-sha>" --generate-notes
```

For a prerelease the command ends in `--prerelease`. Do not substitute a branch name, current `HEAD`, or a different SHA.

If a partial/conflicting tag or Release already exists, stop and investigate. The shared action will not repair it.

## 8. Pinning and upgrading the shared action

Every consumer reference must use a reviewed full 40-character commit SHA:

```yaml
uses: charlie-labs/npm-release-action@<reviewed-40-character-commit-sha>
```

Never use `master`, a release tag, or a shortened SHA.

To upgrade:

1. Review the shared repository diff between the currently pinned SHA and candidate SHA.
2. Confirm CI, security guards, tests, and documentation pass at the candidate SHA.
3. Update the consumer workflow pin in a dedicated PR.
4. Record old/new full SHAs and summarize behavior/security changes.
5. Run the consumer's normal checks; do not publish from the PR.
6. Merge, then monitor the next legitimate versioned release.

For initial bootstrap, merge and review the shared action implementation first, then use its verified full commit SHA in consumer PRs.

## 9. Managed consumer guide copies

A consumer root `RELEASING.md` must have two explicitly separated parts:

1. a **managed canonical section** copied from this guide; and
2. an optional **repository-specific local appendix**.

Use these exact boundary comments around the managed section:

```md
<!-- BEGIN MANAGED CANONICAL NPM RELEASE CONTRACT -->
Managed canonical source: https://github.com/charlie-labs/npm-release-action/blob/<40-character-source-sha>/docs/RELEASING.md

<canonical release contract copied without modification>
<!-- END MANAGED CANONICAL NPM RELEASE CONTRACT -->
```

The exact-source link must use the reviewed 40-character shared-action source SHA. Everything between the boundary comments, including the source link and canonical contract text, is managed content. Other than replacing the source SHA during an intentional synchronization, that section must remain identical to the canonical source at the linked SHA. Consumer repositories must not edit, weaken, omit, or override rules inside the managed section.

A consumer root `AGENTS.md` must include this exact sentence:

```md
For npm releases, follow [RELEASING.md](./RELEASING.md).
```

Repository-specific instructions belong only after the managed section under this exact heading:

```md
## Repository-specific local appendix
```

The local appendix may document repository-owned checks, paths, owners, or monitoring details. It cannot override, weaken, or provide an alternate path around the managed canonical contract. In a conflict, the managed canonical section controls.

Changes are canonical-first:

1. Change and review `docs/RELEASING.md` in `charlie-labs/npm-release-action` first.
2. Land the canonical change and record its new exact 40-character source SHA.
3. Open reviewed consumer PRs that synchronize the managed canonical section from that exact source SHA without modification.
4. In the same consumer PR, update the exact-source link, the full-SHA action pin when applicable, and the exact `AGENTS.md` pointer if missing.
5. Keep repository-specific content in the local appendix and review it separately to ensure it does not override the canonical contract.

A consumer synchronization PR must show the old and new canonical source SHAs and confirm the managed section is identical to the new source. Never change consumer copies first and back-port them later.

---

## Local-only appendix

These commands are for development and package inspection only. They are not alternate publication paths.

```sh
# Shared action repository tests
node --test

# Consumer package inspection
npm pack --dry-run
```

Never add a local publish alias, token-based fallback, PR publication workflow, or ad hoc release command to this appendix.
