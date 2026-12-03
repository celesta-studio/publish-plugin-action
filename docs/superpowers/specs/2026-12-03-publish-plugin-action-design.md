# publish-plugin-action: design

## Intent

Publishing a Celesta plugin to `registry.celesta.studio` from GitHub Actions
is done today by a Python script that lives in the Celesta repository
(`scripts/publish-plugins.py`). Another plugin's repository has to check
Celesta out to run it. This repository replaces the script with a GitHub
Action that any plugin author adds with one `uses:` line.

The action is written in TypeScript and has no runtime dependencies. The
runner's Node.js 24 runs the `.ts` files as they are (type stripping), so
there is no bundle, no transpiled `dist/`, and no `node_modules` in the
repository.

## Goals

- One step publishes: `uses: celesta-studio/publish-plugin-action@v1`.
- The same behavior as `publish-plugins.py` (see [Behavior](#behavior)).
- No runtime dependencies, no build step. What is reviewed is what runs.
- Works on Linux, macOS and Windows GitHub-hosted runners.
- The Inochi2D plugin's release workflow uses this action.

## Non-goals

- Building or packaging a plugin. The action takes finished archives.
- Verifying the attestation or the OIDC token. The registry does both.
- Publishing from outside GitHub Actions. The registry accepts only GitHub
  Actions OIDC tokens.
- Runners without Node.js 24 (old self-hosted runners, old GitHub Enterprise
  Server).
- A Marketplace listing. It can follow once the action is public.
- Switching Celesta's own release workflow. It is a later, separately
  requested change (see [Migration](#migration)).

## Anti-goals

- A committed `dist/` or `node_modules`, or any step that turns the sources
  into something else before they run.
- A composite action whose inner action floats (`@v1`). A user who pins this
  action by commit must get the same code every time.

## Constraints

- The registry requires `Content-Length` on the publish request, a
  `multipart/form-data` body, and an OIDC token it has not seen before (one
  token per request, retries included).
- The registry checks that an attestation was made by the workflow run that
  publishes: it compares the attestation's workflow, commit and run with the
  token's. The workflow it compares is the caller's top-level workflow, so
  attesting inside an action called by that workflow passes.
- A JavaScript action cannot call another action, so
  `actions/attest-build-provenance` can only be called from a composite
  action or from the user's workflow.
- Inside a composite action `uses: ./path` points at the user's workspace,
  not at this repository. The composite action names the inner action as
  `uses: $/publish`, the self repository reference, which GitHub documents as
  resolving to the action's own repository at the running commit (runner
  2.336.0 or newer). Whether it does so when the action is called from
  another repository is checked by the spike (see
  [Running `.ts` as the action's `main`](#running-ts-as-the-actions-main)).
- The registry requires an attestation of every archive of a third-party
  plugin, and will of first-party ones, so `attestation` is always required
  here. A plugin whose repository cannot make attestations cannot publish;
  that is the registry's rule, not this action's.
- Node.js type stripping runs only erasable syntax: no `enum`, `namespace`
  or constructor parameter properties, and imports name the `.ts` file.
- Artifact attestations of a private repository need a paid plan. While this
  repository is private, its CI cannot run `actions/attest-build-provenance`.
- This repository is public (once released). Nothing here names or quotes
  the registry's private source; the service is described only as publishers
  see it.

## Approaches

1. **A JavaScript action only; the user's workflow attests.** Two steps for
   the user (`actions/attest-build-provenance`, then this action). The
   simplest repository, and nothing inside it refers to itself.
2. **A composite action that attests, sets up Node.js and runs the script.**
   One step for the user, but every run downloads Node.js with
   `actions/setup-node`, because a composite `run:` step gets the runner
   image's `node`, which may not be 24.
3. **A composite action that attests, then calls a JavaScript action in
   `publish/` of this repository.** One step for the user. The inner action
   runs on the runner's own Node.js 24, so no `actions/setup-node`. It
   relies on the self repository reference `$/publish`.

**Chosen: 3.** It keeps one step for the user without the Node.js download,
and the inner action stays usable alone, which is approach 1 for those who
want the attestation step in their own workflow.

Dropped earlier: signing with Sigstore inside the script (needs
`@actions/attest` and a bundle), and a reusable workflow (it would force a
separate job and artifact hand-off on the user).

## Layout

```
action.yml                 composite: attest, then the publish action
publish/action.yml         JavaScript action (node24), main: ../src/main.ts
src/main.ts                entry: inputs, the run, the summary, the exit code
src/*.ts                   the parts below
test/*.test.ts             Vitest
docs/                      this design, the plan
```

`src/` is split by what each part knows, each testable without the network:

| Part | Does |
|---|---|
| inputs | Reads `INPUT_*`, with defaults and validation. |
| zip | Reads one file from a ZIP: finds the central directory, reads a stored or deflated entry (`node:zlib`). Fails with a clear message on ZIP64, encryption or another compression method. |
| plugin | Reads a plugin folder: its archives, their one manifest, its id and version. |
| bundle | Reads the SHA-256 subjects of a Sigstore bundle's in-toto statement. |
| multipart | Builds the request body and its `Content-Type`. |
| oidc | Requests a new OIDC token for an audience and masks it in the log. |
| publish | Sends one publish request with the retry rules. Takes the token source, the sender and the sleep as parameters, as the Python `publish()` does. |
| summary | Builds the Markdown job summary. |

## Interface

### `celesta-studio/publish-plugin-action` (composite)

| Input | Default | Meaning |
|---|---|---|
| `archives` | (required) | Folder with one folder per plugin id, each holding `<target>.zip` files. |
| `registry` | `https://registry.celesta.studio` | Registry URL. |
| `audience` | the value of `registry` | Audience of the OIDC token. |

Steps: `actions/attest-build-provenance` with `subject-path:
<archives>/*/*.zip`, pinned by commit SHA, then the publish action
(`uses: $/publish`) with that step's `bundle-path`.

The calling job needs `id-token: write` and `attestations: write`.

There is no dry run here: attesting writes to Sigstore's public log, so a
run that attests is not dry.

### `celesta-studio/publish-plugin-action/publish` (JavaScript)

The inputs above, plus:

| Input | Default | Meaning |
|---|---|---|
| `attestation` | (required) | Path of the Sigstore bundle covering every archive (`bundle-path` of `actions/attest-build-provenance`). |
| `dry-run` | `false` | Check the archives and the bundle; send nothing. Needs no OIDC token. |

The calling job needs `id-token: write` (not for a dry run).

Neither action has outputs. The result is the log, the job summary and the
exit code.

## Behavior

The same as `publish-plugins.py`; its tests are the reference and are ported
to Vitest case by case.

1. Read the bundle's subjects. Fail if it is not a Sigstore bundle of an
   in-toto statement.
2. For each plugin folder (sorted by name; fail if there is none):
   - every `*.zip` is one target, named by the file's stem;
   - each must hold `celesta-plugin.json` at its root, and all of a plugin's
     archives must hold the same bytes;
   - the manifest's `id` must equal the folder's name;
   - each archive's SHA-256 must be among the bundle's subjects.
   Every plugin is checked before anything is sent.
3. For each plugin, send one `POST <registry>/api/v1/publish`:
   `multipart/form-data` with `Content-Length`, the parts in this order:
   `manifest`, then per target `archive:<target>` and `attestation:<target>`
   (the same bundle for each). `Authorization: Bearer <token>` with a new
   OIDC token.
4. Read the answer:
   - 2xx: published.
   - `409` with `"error": "version_exists"` on the first attempt: already
     published, skipped. This is what makes a failed run safe to re-run.
   - no answer, or 502, 503 or 504: retry, up to 3 attempts, waiting 10 s
     then 20 s, each with a new token.
   - `409 version_exists` after a retry: fail, and say that an earlier
     attempt may have published the version or left it pending, and that a
     re-run tells them apart.
   - anything else: fail.
5. A failed plugin does not stop the others. The step fails at the end if
   any failed.
6. Each plugin gets a log line (`::notice` when skipped, `::error` when
   failed, with the registry's answer printed). A table of plugin, version,
   targets and result goes to the log and the job summary, with the
   registry's answer in a `<details>` block for published and failed ones.

The OIDC token is masked with `::add-mask::` before anything else can log
it. The sender is `node:https` with the body as bytes, its `Content-Length`
stated, and an 8 minute timeout for the whole answer; a timeout counts as no
answer, and a redirect is an answer that is not followed. The registry
answers within about 5 minutes, with a 503 when its checks of the archives
take longer, so the action waits longer than that: giving up first would
leave the request's outcome unknown. Global `fetch` waits 5 minutes at most
for an answer's headers, which is why it is not used (changed after the
whole-branch review; the first design had `fetch` and 5 minutes).

## Running `.ts` as the action's `main`

**Result (2026-12-03):** both checks passed, so the design stands as
written.

- `main: main.ts` runs on `ubuntu-latest`, `macos-latest` and
  `windows-latest`. Each ran Node.js v24.22.1 with no extra flags
  (`process.execArgv` is empty) and printed no experimental warning. No
  `main.js` shim is needed.
- A composite action's `uses: $/spike/inner`, called from another
  repository at a branch's commit and at `main`, ran that commit's code each
  time. The inner action is `uses: $/publish`.
- The repository became public before the spike, so the constraint about
  attestations in a private repository no longer applies: CI can attest.

What was checked, as planned:

GitHub's documentation does not say whether `runs.main` may name a `.ts`
file. **The first task of the plan is a spike** in this repository: a
workflow that runs the publish action in a dry run on Linux, macOS and
Windows runners, and reports the runner's Node.js version and whether a
type stripping warning is printed.

- If it runs: `main: ../src/main.ts`.
- If the runner refuses a `.ts` main: `publish/main.js` holding only
  `import '../src/main.ts';` becomes the entry. Still no build step.
- If a runner's Node.js 24 prints the experimental warning, that is
  accepted; it is noted in the README.

The spike's workflow stays as the end-to-end CI job.

**The spike also checks `$/publish`** from a second, throwaway private
repository: a workflow there calls a test composite action of this
repository that calls an inner action with `$/`, at a commit that is not the
default branch's head, and the inner action reports which commit's code ran.

- If it runs the calling commit's code: the design stands, and a release is
  a tag (`vX.Y.Z`, and the moving `v1`) on `main`.
- If not: the fallback is to name the inner action by a commit SHA of this
  repository, set by a follow-up commit and checked in CI (the trees of
  `publish/`, `src/` and `package.json` at that SHA equal `HEAD`'s, and the
  SHA is an ancestor of `main`, with merge commits only). That is a design
  change, brought back for approval before it is built.

## Tooling

- Node.js 24 and pnpm, pinned with mise as in Celesta.
- Dev dependencies only: Vitest, oxlint with type-aware linting and type
  checking (`oxlint --type-aware --type-check`, through `oxlint-tsgolint`),
  `@types/node`. If oxlint's type checking cannot be made to cover the
  project, `tsc --noEmit` is the fallback, and the plan says which was used.
- `tsconfig.json`: `noEmit`, `erasableSyntaxOnly`, `verbatimModuleSyntax`,
  `allowImportingTsExtensions`, `strict`, `module: nodenext`.
- Tests are TypeScript, import from `../src`, and build their ZIP and bundle
  fixtures in code. The ZIP reader is also tested against archives written
  by a real ZIP tool (stored and deflated entries, a data descriptor).

## CI

On pull requests and `main`:

- oxlint (lint and types) and Vitest;
- the end-to-end job: the publish action by local path (`uses: ./publish`)
  in a dry run, with a fixture plugin folder and a bundle made in the job,
  on the three runner systems.

The composite action cannot be run end to end while the repository is
private (see Constraints): its attest step needs a public repository.

## Releases

A release is a tag `vX.Y.Z` on `main`, and the moving tag `v1` set to it.
Users who pin by commit, or through a lockfile, run that commit's
`action.yml` and, through `$/publish`, that commit's `publish/` and `src/`.

## Migration

A failed publish from Celesta's release is costly: its workflow runs only on
release tags, a re-run uses the tag's own pinned actions, and plugin
versions follow Celesta's, so a fix needs a new Celesta version. The
Inochi2D plugin has not published yet and releases on its own tags, so it
goes first, and Celesta is not part of this work:

1. This repository becomes public (a separate, confirmed step after the
   action is implemented and reviewed) and gets its first tag.
2. **Inochi2D plugin** (`celesta-studio/celesta-plugin-inochi2d`, the open
   pull request that adds its release workflow): the publish job drops the
   Celesta checkout and the script and uses the composite action. Its first
   release is the composite action's first real run.
3. **Celesta** (`celesta-studio/Celesta`), later and only when asked for,
   after that release published (not in this work's plan):
   `plugin-release.yml`'s publish job replaces its attest and publish steps
   with the composite action; `scripts/publish-plugins.py` and
   `scripts/test_publish_plugins.py` are deleted, with any CI step that runs
   them; `actions.lock` gains the action and what it uses; a `docs/handoff/`
   note records the change.

## Left to the builder

- File names inside `src/` and `test/`.
- The wording of log and error messages (the script's are the starting
  point).
- Whether the ZIP reader accepts a ZIP comment of any length or caps the
  search for the end-of-central-directory record.
