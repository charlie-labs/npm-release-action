# npm-release-action

A zero-input composite GitHub Action for publishing a changed root npm package through npm Trusted Publishing and creating the matching GitHub Release.

The action is intentionally narrow: it compares the root `package.json` version at `GITHUB_SHA` with `GITHUB_SHA^`. An unchanged version is a successful no-op before release metadata validation or any external mutation.

## Security boundary

**The consumer workflow owns:**

- the trigger, branch and path filters, and concurrency policy;
- checking out the merge commit with full history;
- selecting a supported Node/npm toolchain;
- repository-specific installation, generation, tests, and build checks;
- granting only `contents: write` and `id-token: write` for the release job;
- pinning this action and every other action to a reviewed full commit SHA.

**This action owns:**

- confirming checked-out `HEAD` matches `GITHUB_SHA` and, for a changed committed version, the complete parsed working-tree `package.json` exactly matches the reviewed manifest at `GITHUB_SHA`;
- comparing the current and predecessor versions;
- validating changed release metadata;
- checking GitHub tag and Release state before npm is invoked;
- running `npm pack --dry-run` and one non-retried `npm publish`;
- creating the GitHub Release only after npm succeeds;
- failing closed on partial, conflicting, or ambiguous state.

It never reads npm state, changes dist-tags, repairs GitHub artifacts, or consumes `NPM_TOKEN`/`NODE_AUTH_TOKEN`. npm authentication is OIDC Trusted Publishing only.

## Requirements

- GitHub-hosted Linux runner
- Node.js **22.14.0 or newer**
- npm **11.5.1 or newer**
- root `package.json`
- checkout with `fetch-depth: 0`
- npm Trusted Publisher configured for the **exact** GitHub owner, repository, workflow filename, and optional environment used by the consumer
- workflow permissions `contents: write` and `id-token: write`

The package's `repository` field must be present, but the action deliberately does not compare it to the current GitHub repository. npm's Trusted Publisher configuration, not package metadata, enforces the exact repository/workflow identity.

## Usage

Start from [`examples/release.yml`](examples/release.yml). The example is deliberately non-runnable until its bootstrap placeholders and repository-specific checks are replaced.

```yaml
- name: Publish changed version
  uses: charlie-labs/npm-release-action@REPLACE_WITH_REVIEWED_40_CHARACTER_COMMIT_SHA
```

Production consumers must use the complete 40-character commit SHA, never a branch, mutable tag, or shortened SHA. For the first rollout, merge this repository's implementation PR, review the merge commit, and bootstrap consumers with that exact full SHA. Follow the upgrade procedure in [`docs/RELEASING.md`](docs/RELEASING.md) for later changes.

The action has no inputs. Internally, it maps the workflow built-in GitHub token to `GH_TOKEN`.

## Release behavior

For a changed version, the root package must have:

- a non-empty `name`;
- valid SemVer `version`;
- a present `repository` string or object with a URL;
- `publishConfig.access` exactly `public` or `restricted`;
- `private` not equal to `true`.

Stable versions publish to npm's default `latest` tag and create a normal GitHub Release. SemVer prereleases publish with `--tag next` and create a GitHub prerelease.

Before npm runs, the action inspects `v<version>`:

- neither tag nor Release exists: pack, publish once, then create the Release;
- both exist and exactly match `GITHUB_SHA`, tag identity, and prerelease status: successful no-op;
- any partial or conflicting state: fail without npm and never move, delete, or repair anything.

Annotated and lightweight tags are resolved to their commit. GitHub API errors are failures, not evidence that an artifact is absent.

## Failure handling

- Pack failure: no publish and no Release.
- Publish failure: no Release and no automatic retry.
- Already-published/immutable-version response: fail closed, require authorized manual verification of the exact package/version, prohibit republishing, preserve the original SHA, and print the conditional exact GitHub Release recovery command.
- Release creation failure after npm success: print an exact copyable `gh release create` recovery command.

Logs and `GITHUB_STEP_SUMMARY` record the previous/current versions, classification, command shapes, tag, target SHA, result, and recovery instructions where relevant. Commands are executed without shell interpolation.

See the canonical operating guide: [`docs/RELEASING.md`](docs/RELEASING.md).

## Development

```sh
node --test
```

Tests use temporary Git repositories and fake `npm`/`gh` executables. They perform no network access, package publication, or GitHub mutation.

## License

[MIT](LICENSE)
