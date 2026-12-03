# publish-plugin-action Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A GitHub Action that publishes Celesta plugin archives to `registry.celesta.studio`, written in TypeScript that the runner's Node.js 24 runs as it is.

**Architecture:** The root `action.yml` is a composite action: it attests the archives, then calls the JavaScript action in `publish/` through the self repository reference `$/publish`. The JavaScript action's `main` is `src/main.ts`; `src/` is small modules with no dependencies, each tested without the network.

**Tech Stack:** Node.js 24 (type stripping), pnpm, Vitest, oxlint (lint and type check), GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-03-publish-plugin-action-design.md`

## Global Constraints

- No runtime dependencies: `package.json` has `devDependencies` only. No `dist/`, no committed `node_modules`.
- Only erasable TypeScript syntax: no `enum`, `namespace`, constructor parameter properties. Imports name the `.ts` file (`./zip.ts`).
- `package.json` has `"type": "module"` and `"private": true`.
- Only `node:` built-ins and globals (`fetch`, `AbortSignal`, `Buffer`).
- Tests are Vitest, TypeScript, in `test/`, and import from `../src/…`.
- Red and green runs name the one test file (`pnpm exec vitest run test/zip.test.ts`); the full suite and lint run once at the end of each task.
- Defaults: registry `https://registry.celesta.studio`; audience = the registry value; 3 attempts; waits 10 s then 20 s; retry on no answer, 502, 503, 504; request timeout 5 minutes; manifest file `celesta-plugin.json`; `User-Agent: celesta-publish-plugin-action`.
- Nothing in this repository names or quotes the registry's private source.
- Third-party actions in workflows and `action.yml` are pinned by commit SHA with the version in a comment.
- Creating or deleting a repository, changing repository settings, making this repository public, pushing a tag, and pushing to another repository's branch each need the maintainer's confirmation at that step.

## Review Focus

1. **A ZIP written by a real tool** (deflated entries, a data descriptor, a `celesta-plugin.json` that is not the first entry): the manifest is read. Task 2 tests committed fixtures.
2. **The registry's answer is not JSON** (a gateway's HTML with 502, or a 409 with plain text): no crash; 502 retries, a non-JSON 409 fails with the text. Task 5.
3. **A manifest that is not JSON, or lacks `version`**: a `PublishFailure` naming the archive, not a stack trace. Task 3.
4. **`fetch` throws** (DNS failure, connection reset, timeout): counts as no answer, retried with a new token; the token is in no log line or summary. Task 5.
5. **A dry run without OIDC variables** in the environment: passes, and requests no token. Task 6.

---

### Task 1: Spike: a `.ts` main, and `$/` from another repository

Settles the two open questions of the spec before anything is built on them. Nothing of the spike's `spike/` folder survives the task.

**Files:**
- Create: `package.json`, `mise.toml`, `.gitignore`, `tsconfig.json`, `.oxlintrc.json`, `LICENSE-MIT`, `LICENSE-APACHE`
- Create (temporary): `spike/action.yml`, `spike/inner/action.yml`, `spike/inner/main.ts`, `.github/workflows/spike.yml`
- Modify: the spec, section "Running `.ts` as the action's `main`" (record the results)

- [ ] **Step 1: Scaffold the project**

`mise.toml`: Node.js `24`, pnpm (the versions Celesta's `mise.toml` pins, if readable; else current). `package.json`: `"type": "module"`, `"private": true`, `"license": "MIT OR Apache-2.0"` (as the Inochi2D plugin; builder's call, flagged to the maintainer), scripts `"lint": "oxlint --type-aware --type-check"`, `"test": "vitest run"`; devDependencies `oxlint`, `oxlint-tsgolint`, `vitest`, `@types/node` at exact current versions. `tsconfig.json`: `noEmit`, `strict`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions`, `module`/`moduleResolution` `nodenext`, `target` `es2024`, `types: ["node"]`, include `src`, `test`. `.gitignore`: `node_modules`.

- [ ] **Step 2: Check the lint command type-checks**

Write a scratch `src/scratch.ts` with `const n: number = 'x';`. Run `pnpm install && pnpm run lint`.
Expected: an error for that line. If oxlint cannot report it, add `typescript` as a devDependency, change the script to `oxlint && tsc --noEmit`, and note it in the README's development section later. Delete the scratch file.

- [ ] **Step 3: Write the spike actions**

`spike/inner/main.ts`: uses a type annotation and an `import type`, prints `process.version`, the constant `MARKER`, and `process.execArgv`. `spike/inner/action.yml`: `using: node24`, `main: main.ts`. `spike/action.yml`: composite with one step `uses: $/spike/inner`. `MARKER` is `'main'` on `main`.

`.github/workflows/spike.yml` (on `workflow_dispatch` and push): a matrix of `ubuntu-latest`, `macos-latest`, `windows-latest`; checkout, then `uses: ./spike/inner`.

- [ ] **Step 4: Run the `.ts` main check**

Push `main` (first push of this repository; confirm with the maintainer). Read the three jobs' logs.
Expected: each prints the Node.js version and `MARKER main`. Record per system: the version, and whether an `ExperimentalWarning` line appears.
If the runner refuses `main.ts`: add `spike/inner/main.js` holding `import './main.ts';`, point `main` at it, run again.

- [ ] **Step 5: Run the `$/` check from a second repository**

With the maintainer's confirmation: create the private repository `celesta-studio/publish-plugin-action-spike`, and allow this repository's actions to be used by the organization's repositories (Settings → Actions → General → Access). Push a branch `spike-branch` here whose `MARKER` is `'branch'`. In the second repository, a workflow with two steps: `uses: celesta-studio/publish-plugin-action/spike@<SHA of spike-branch>` and `uses: celesta-studio/publish-plugin-action/spike@main`.
Expected: the first prints `MARKER branch`, the second `MARKER main`. That shows `$/` resolves to this repository at the commit the caller named.
If the first prints `main`, or either step fails to resolve: **stop**. Report to the maintainer; the spec's fallback (naming the inner action by SHA) is a design change that needs approval.

- [ ] **Step 6: Record and clean up**

Write the results into the spec section (versions, warning or not, which `main` form, `$/` result). Delete `spike/`, `.github/workflows/spike.yml` and the branch `spike-branch`. With confirmation, delete the second repository and restore the access setting if the maintainer wants it restored.

- [ ] **Step 7: Commit**

`git commit -m "Set the project up, and record the runner checks"`

---

### Task 2: Read one file from a ZIP

**Files:**
- Create: `src/errors.ts`, `src/zip.ts`, `test/zip.test.ts`, `test/helpers.ts`
- Create: `test/fixtures/deflated.zip`, `test/fixtures/descriptor.zip` (binary, committed)

**Interfaces:**
- Produces: `class PublishFailure extends Error { readonly body: string; constructor(message: string, body?: string) }` in `src/errors.ts`.
- Produces: `readZipEntry(zip: Uint8Array, name: string): Uint8Array | undefined` in `src/zip.ts`. `undefined` when no entry has that exact name. Throws `PublishFailure` when the bytes are not a ZIP, or the entry is encrypted, ZIP64, or compressed with a method other than 0 (stored) or 8 (deflate).
- Produces: `makeZip(files: Record<string, string | Uint8Array>, options?: { deflate?: boolean }): Uint8Array` in `test/helpers.ts`, a minimal ZIP writer for tests (local headers, central directory, end record; CRC-32 from `node:zlib`'s `crc32`).

- [ ] **Step 1: Make the fixtures**

Both hold `other.txt` first, then `celesta-plugin.json` with the bytes `{"id":"fixture","version":"1.0.0"}`. `deflated.zip`: `zip -9` (Info-ZIP). `descriptor.zip`: written through a pipe so entries carry a data descriptor (`zip -fd`, or Python's `zipfile` writing to a non-seekable stream). Check with `unzip -Zv` that the flags are as intended.

- [ ] **Step 2: Write the failing tests** (`test/zip.test.ts`)

```ts
const manifest = '{"id":"fixture","version":"1.0.0"}';
test('reads a stored entry', () => expect(text(readZipEntry(makeZip({ 'a.json': 'x' }), 'a.json'))).toBe('x'));
test('reads a deflated entry', () => expect(text(readZipEntry(makeZip({ 'a.json': 'x'.repeat(5000) }, { deflate: true }), 'a.json'))).toBe('x'.repeat(5000)));
test('an absent name is undefined', () => expect(readZipEntry(makeZip({ 'dir/a.json': 'x' }), 'a.json')).toBeUndefined());
test("reads Info-ZIP's deflated archive", () => expect(text(readZipEntry(fixture('deflated.zip'), 'celesta-plugin.json'))).toBe(manifest));
test('reads an archive with data descriptors', () => expect(text(readZipEntry(fixture('descriptor.zip'), 'celesta-plugin.json'))).toBe(manifest));
test('bytes that are not a ZIP are refused', () => expect(() => readZipEntry(Buffer.from('not a zip'), 'a')).toThrow(PublishFailure));
test('a ZIP comment does not hide the end record', …); // makeZip output + a patched comment length and 300 comment bytes
test('another compression method is refused', …);    // patch the method field to 12; message names the method
```

- [ ] **Step 3: Run them to see them fail**

Run: `pnpm exec vitest run test/zip.test.ts` — Expected: FAIL, module not found.

- [ ] **Step 4: Implement `src/errors.ts` and `src/zip.ts`**

Find the end-of-central-directory record by scanning back from the end (at most 22 + 65535 bytes). Sizes, method and local header offset come from the central directory entry, never from the local header (a data descriptor leaves the local ones zero). Refuse when the end record's counts or offsets are `0xFFFF`/`0xFFFFFFFF` (ZIP64) or general purpose bit 0 is set (encrypted). Inflate with `inflateRawSync`.

- [ ] **Step 5: Run the tests, then the suite and lint**

Run: `pnpm exec vitest run test/zip.test.ts`, then `pnpm test && pnpm run lint` — Expected: PASS, no lint errors.

- [ ] **Step 6: Commit** — `git commit -m "Read a file from a ZIP archive"`

---

### Task 3: Read plugin folders and the bundle's subjects

**Files:**
- Create: `src/plugin.ts`, `src/bundle.ts`, `test/plugin.test.ts`, `test/bundle.test.ts`
- Modify: `test/helpers.ts`

**Interfaces:**
- Consumes: `readZipEntry`, `PublishFailure`, `makeZip`.
- Produces, in `src/plugin.ts`:
  ```ts
  export type Archive = { target: string; path: string; data: Uint8Array };
  export type Plugin = { id: string; version: string; manifest: Uint8Array; archives: Archive[] };
  export const MANIFEST = 'celesta-plugin.json';
  export function readPlugin(folder: string): Plugin;
  export function readPlugins(root: string, subjects: ReadonlySet<string>): Plugin[];
  ```
- Produces, in `src/bundle.ts`: `bundleSubjects(bundle: Uint8Array): Set<string>` (lowercase hex SHA-256 digests).
- Produces, in `test/helpers.ts`: `makeBundle(digests: string[]): Uint8Array` (a JSON object with `dsseEnvelope.payload`, the base64 of an in-toto statement whose `subject` entries are `{ name, digest: { sha256 } }`), `sha256(data: Uint8Array): string`, and `writeTree(files: Record<string, Uint8Array | string>): string` (a new temporary directory, removed after each test).

- [ ] **Step 1: Write the failing tests**

`test/plugin.test.ts`:
- `a plugin is its archives and their one manifest`: a folder `demo` with `linux-x86_64.zip` and `macos-aarch64.zip` holding the manifest `{"id":"demo","version":"1.2.3"}` → `id` `demo`, `version` `1.2.3`, `manifest` equals those bytes, `archives.map(a => a.target)` equals `['linux-x86_64', 'macos-aarch64']` (sorted by file name).
- `archives with different manifests are refused`: message contains both paths' names and `differs`.
- `an archive without a manifest at its root is refused`: the manifest only at `demo/celesta-plugin.json` → message contains `has no celesta-plugin.json at its root`.
- `a folder must be named after its plugin`: folder `other`, manifest id `demo` → `PublishFailure`.
- `a folder with no archives is refused`.
- `a manifest that is not JSON is refused` and `a manifest without a version is refused`: `PublishFailure` whose message contains the archive's path (Review Focus 3).
- `plugins are read in name order, and files beside the folders are ignored`: root with folders `b`, `a` and a file `notes.txt` → ids `['a', 'b']`.
- `a root with no plugin folders is refused`.
- `an archive the bundle does not name is refused`: subjects lacking one archive's digest → message contains that path and its digest.
- `every plugin is checked before any is returned`: plugin `a` valid, `b` unattested → throws.

`test/bundle.test.ts`:
- `subjects are the statement's sha256 digests`: `makeBundle(['aa', 'bb'])` → `new Set(['aa', 'bb'])`.
- `a subject without a sha256 digest is skipped`.
- `bytes that are not a Sigstore bundle are refused`: `{}`, `not json`, and a bundle whose payload is not base64 JSON → `PublishFailure` containing `not a Sigstore bundle of an in-toto statement`.

- [ ] **Step 2: Run them to see them fail** — `pnpm exec vitest run test/plugin.test.ts test/bundle.test.ts`

- [ ] **Step 3: Implement `src/bundle.ts` and `src/plugin.ts`**

`readPlugin` takes `*.zip` files directly in the folder, sorted by name; `target` is the file name without `.zip`. `id` and `version` must be strings. `readPlugins` lists the root's directories sorted by name, reads each, then checks each archive's SHA-256 (`node:crypto`) against `subjects`.

- [ ] **Step 4: Run the tests, then the suite and lint** — Expected: PASS.

- [ ] **Step 5: Commit** — `git commit -m "Read plugin folders and the attestation's subjects"`

---

### Task 4: Build the request body and the summary

**Files:**
- Create: `src/multipart.ts`, `src/summary.ts`, `test/multipart.test.ts`, `test/summary.test.ts`

**Interfaces:**
- Consumes: `Plugin`, `MANIFEST`.
- Produces, in `src/multipart.ts`:
  ```ts
  export type Part = { name: string; filename: string; contentType: string; data: Uint8Array };
  export function publishParts(plugin: Plugin, bundle: Uint8Array): Part[];
  export function multipart(parts: Part[]): { body: Uint8Array; contentType: string };
  ```
- Produces, in `src/summary.ts`:
  ```ts
  export type Row = { id: string; version: string; targets: string[]; result: string; body: string };
  export function summary(rows: Row[]): string;
  ```

- [ ] **Step 1: Write the failing tests**

`test/multipart.test.ts`:
- `the parts are the manifest, then each target's archive and attestation`: for targets `linux-x86_64`, `macos-aarch64` the names are exactly `['manifest', 'archive:linux-x86_64', 'attestation:linux-x86_64', 'archive:macos-aarch64', 'attestation:macos-aarch64']`; filenames `celesta-plugin.json`, `<target>.zip`, `<target>.sigstore.json`; content types `application/json`, `application/zip`, `application/json`; every attestation part's data is the bundle.
- `the body parses back to its parts`: `new Response(body, { headers: { 'content-type': contentType } }).formData()` yields the same names in order, and each file's bytes equal the part's data (include a part whose data holds `\r\n--`).
- `the content type names the boundary`: matches `/^multipart\/form-data; boundary=celesta-[0-9a-f]{32}$/`.
- `the boundary does not occur in any part`.

`test/summary.test.ts`:
- `a row per plugin`: output starts with `## Registry publish`, and has the line ``| `demo` | `1.2.3` | `linux-x86_64`, `macos-aarch64` | published |``.
- `a row with a body shows it in a details block`: contains `<details><summary>demo: the registry's answer</summary>` and the body inside a fenced `json` block; a row with an empty body adds no `<details>`.

- [ ] **Step 2: Run them to see them fail** — `pnpm exec vitest run test/multipart.test.ts test/summary.test.ts`

- [ ] **Step 3: Implement both**

Each part's header is `Content-Disposition: form-data; name="<name>"; filename="<filename>"` and `Content-Type`, with CRLF line ends. The boundary is `celesta-` plus 32 random hex digits, drawn again while any part contains it.

- [ ] **Step 4: Run the tests, then the suite and lint** — Expected: PASS.

- [ ] **Step 5: Commit** — `git commit -m "Build the publish request body and the job summary"`

---

### Task 5: Get a token, send, and retry

**Files:**
- Create: `src/oidc.ts`, `src/publish.ts`, `test/oidc.test.ts`, `test/publish.test.ts`

**Interfaces:**
- Consumes: `PublishFailure`.
- Produces, in `src/oidc.ts`:
  ```ts
  export function oidcToken(audience: string, env?: NodeJS.ProcessEnv, fetcher?: typeof fetch, log?: (line: string) => void): Promise<string>;
  ```
- Produces, in `src/publish.ts`:
  ```ts
  export type Answer = { status: number | undefined; text: string }; // status undefined: no answer came
  export type Deps = {
    token: (audience: string) => Promise<string>;
    post: (url: string, token: string, body: Uint8Array, contentType: string) => Promise<Answer>;
    sleep: (ms: number) => Promise<void>;
    log: (line: string) => void;
  };
  export function send(url: string, token: string, body: Uint8Array, contentType: string, fetcher?: typeof fetch): Promise<Answer>;
  export function publish(registry: string, audience: string, body: Uint8Array, contentType: string, deps: Deps): Promise<{ result: 'published' | 'exists'; text: string }>;
  ```

- [ ] **Step 1: Write the failing tests**

`test/oidc.test.ts` (a fake `fetcher`):
- `asks the runner for a token for the audience`: with `ACTIONS_ID_TOKEN_REQUEST_URL=https://runner.example/token?api-version=2` and `ACTIONS_ID_TOKEN_REQUEST_TOKEN=req`, the requested URL is `https://runner.example/token?api-version=2&audience=https%3A%2F%2Fregistry.celesta.studio`, the header `Authorization` is `bearer req`, and the result is the answer's `value`.
- `a URL without a query gets one`: `…/token` → `…/token?audience=…`.
- `the token is masked before it is returned`: `log` received exactly `::add-mask::<token>`.
- `without the runner's variables it fails`: message contains `` `permissions: id-token: write` ``.
- `an answer that is not 200 fails`: a `PublishFailure` naming the status.

`test/publish.test.ts` (fake `Deps`; `token` returns `t1`, `t2`, …; `sleep` records its arguments):
- `created is published`: `201` → `{ result: 'published', text }`; posted to `https://registry.celesta.studio/api/v1/publish` (a trailing `/` on the registry is dropped).
- `version_exists is skipped`: `409` with `{"error":"version_exists"}` on the first attempt → `result` `'exists'`.
- `other refusals fail with the answer`: `403` `{"error":"not_owner"}` → `PublishFailure` with message `403` and `body` the answer's text; one post.
- `a 409 that is not JSON fails` (Review Focus 2).
- `each retry has a new token`: answers `503`, no answer, `201` → tokens `['t1', 't2', 't3']`, sleeps `[10000, 20000]`, published.
- `a gateway's HTML is retried` (Review Focus 2): `502` with `<html>` then `201` → published.
- `retries stop`: three `504` → `PublishFailure` with message `504`; three posts.
- `no answer three times fails as no answer`: message `no answer`.
- `version_exists after a retry fails`: `503` then `409 version_exists` → message contains `after a retry` and `Re-run the job`.
- `the token is in no log line`: after the retry test, no `log` argument contains `t1`.

`send` tests (a fake `fetcher`):
- `sends the body with its headers`: method `POST`; `Authorization: Bearer t`; the given `Content-Type`; `User-Agent: celesta-publish-plugin-action`; `body` is the same bytes; a `signal` is set.
- `a thrown fetch is no answer` (Review Focus 4): fetcher rejects with `TypeError('fetch failed')` → `{ status: undefined, text }` whose text contains `fetch failed`.
- `an error answer is returned, not thrown`: `403` with text → `{ status: 403, text }`.

- [ ] **Step 2: Run them to see them fail** — `pnpm exec vitest run test/oidc.test.ts test/publish.test.ts`

- [ ] **Step 3: Implement both**

`send` uses `AbortSignal.timeout(300_000)`; a timeout or any rejection becomes `status: undefined`. The retry log line is `Attempt <n> got <status or "no answer">: <text>; retrying with a new token`.

- [ ] **Step 4: Run the tests, then the suite and lint** — Expected: PASS.

- [ ] **Step 5: Commit** — `git commit -m "Request tokens and send a publish with retries"`

---

### Task 6: The publish action, and its end-to-end job

**Files:**
- Create: `src/inputs.ts`, `src/run.ts`, `src/main.ts`, `publish/action.yml`, `test/inputs.test.ts`, `test/run.test.ts`, `test/e2e/make-fixture.ts`, `.github/workflows/ci.yml`

**Interfaces:**
- Consumes: everything above.
- Produces, in `src/inputs.ts`:
  ```ts
  export type Inputs = { archives: string; attestation: string; registry: string; audience: string; dryRun: boolean };
  export function readInputs(env: NodeJS.ProcessEnv): Inputs;
  ```
  Reads `INPUT_ARCHIVES`, `INPUT_ATTESTATION` (both required, trimmed), `INPUT_REGISTRY` (default `https://registry.celesta.studio`), `INPUT_AUDIENCE` (default: the registry), `INPUT_DRY-RUN` (`true` or `false`, default `false`; anything else is a `PublishFailure`).
- Produces, in `src/run.ts`: `run(inputs: Inputs, deps: Deps & { summaryFile?: string }): Promise<number>` (the exit code).

- [ ] **Step 1: Write the failing tests**

`test/inputs.test.ts`: the defaults; an explicit audience; `a missing archives input is refused` (message names `archives`); `dry-run must be true or false` (`yes` is refused).

`test/run.test.ts` (a temporary tree with two plugins `a`, `b`, a matching bundle, fake `Deps`):
- `publishes each plugin and reports them`: two posts in order `a`, `b`; returns `0`; the summary file has both rows with `published`.
- `a failed plugin does not stop the others`: `a` → `403`, `b` → `201` → returns `1`; two posts; the log has `::error title=a 1.0.0 was not published::403`; the summary's row for `a` starts with `failed: 403` and shows the answer.
- `an existing version is a notice`: log has `::notice title=a 1.0.0::already in the registry (409 version_exists), skipped`; returns `0`.
- `a dry run sends nothing and asks for no token` (Review Focus 5): `token` and `post` are never called; rows say `dry run, not sent`; returns `0`.
- `a bad archive stops the run before anything is sent`: `b` unattested → rejects with `PublishFailure`; no posts.

- [ ] **Step 2: Run them to see them fail** — `pnpm exec vitest run test/inputs.test.ts test/run.test.ts`

- [ ] **Step 3: Implement `inputs.ts`, `run.ts`, `main.ts`**

`run` reads the bundle, `readPlugins`, then per plugin logs `<id> <version>: <targets> (<n> bytes)` and publishes; it appends the summary to `summaryFile` when set and logs it. `main.ts` builds the real `Deps` (`oidcToken`, `send`, `setTimeout`, `console.log`), passes `GITHUB_STEP_SUMMARY`, sets `process.exitCode`, and on a thrown `PublishFailure` prints `::error::<message>` and exits 1.

- [ ] **Step 4: Write `publish/action.yml`**

`name: Publish a Celesta plugin (with an attestation you made)`; inputs `archives` (required), `attestation` (required), `registry`, `audience`, `dry-run` with the spec's descriptions and defaults (`audience` default empty); `runs: using: node24`, `main:` the form Task 1 recorded (`../src/main.ts`, or the shim).

- [ ] **Step 5: Write the end-to-end fixture and CI**

`test/e2e/make-fixture.ts <dir>`: writes `<dir>/archives/e2e-demo/{linux-x86_64,any}.zip` and `<dir>/bundle.json` with `makeZip` and `makeBundle`.

`.github/workflows/ci.yml`, on pull requests and pushes to `main`, `permissions: contents: read`:
- job `check`: mise, `pnpm install --frozen-lockfile`, `pnpm run lint`, `pnpm test`.
- job `e2e`, matrix `ubuntu-latest`, `macos-latest`, `windows-latest`: checkout; `node test/e2e/make-fixture.ts "$RUNNER_TEMP/e2e"` (`shell: bash`); `uses: ./publish` with `archives`, `attestation` and `dry-run: true`. No `id-token` permission.

- [ ] **Step 6: Run everything**

Run: `pnpm test && pnpm run lint`, and locally `INPUT_ARCHIVES=… INPUT_ATTESTATION=… INPUT_DRY-RUN=true node src/main.ts` against a fixture made by the script (use `env` to set the hyphenated name).
Expected: PASS; the local run prints the table with `dry run, not sent` and exits 0.

- [ ] **Step 7: Commit, push, and read CI**

`git commit -m "Add the publish action and its dry-run check"`. After the push, all four jobs pass; the `e2e` logs show the table on each system.

---

### Task 7: The composite action and the README

**Files:**
- Create: `action.yml`, `README.md`

- [ ] **Step 1: Write `action.yml`**

`name: Publish a Celesta plugin`, `description`, `branding` left out. Inputs `archives` (required), `registry` (default `https://registry.celesta.studio`), `audience` (default empty). Steps:
1. `id: attest`, `uses: actions/attest-build-provenance@<SHA> # v4.2.2` (the version Celesta's release uses; take the SHA from that tag), `with: subject-path: ${{ inputs.archives }}/*/*.zip`.
2. `uses: $/publish`, `with:` `archives`, `registry`, `audience`, and `attestation: ${{ steps.attest.outputs.bundle-path }}`.

- [ ] **Step 2: Write `README.md`**

Sections: what it does (one paragraph); before you start (the plugin id's publisher and this workflow registered at `registry.celesta.studio`; a public repository, since attestations need one); usage, a whole job with `permissions: contents: read, id-token: write, attestations: write`, the download of the archives, and the action; the archives layout (`<archives>/<plugin id>/<target>.zip`, each with the same `celesta-plugin.json` at its root); inputs table; what happens on a re-run (`409 version_exists` is skipped); the `publish` action for those who attest themselves, with its `dry-run`; requirements (a runner with Node.js 24 and `$/` support, 2.336.0 or newer; not GitHub Enterprise Server); development (`pnpm install`, `pnpm test`, `pnpm run lint`, no build step, and the type stripping syntax limits); license.

- [ ] **Step 3: Check**

Run: `pnpx --package=action-validator action-validator action.yml publish/action.yml` (or `actionlint` if it reads action metadata), and `pnpm test && pnpm run lint`. Expected: no errors. If the validator does not know `$/` or `node24`, note that and rely on Task 8's real run.

- [ ] **Step 4: Commit** — `git commit -m "Add the composite action and the README"`

---

### Task 8: Go public, tag, and switch the Inochi2D plugin

Every step here changes something outside this repository's working tree. Each one waits for the maintainer's confirmation.

- [ ] **Step 1: Review before going public**

A whole-branch review of `main` (code, README, both `action.yml`, history free of anything private). Fix what it finds in new commits.

- [ ] **Step 2: Make the repository public** (maintainer confirms). Check that CI still passes.

- [ ] **Step 3: Tag** (maintainer confirms): `v1.0.0` on `main`, and `v1` on the same commit.

- [ ] **Step 4: Switch the Inochi2D plugin's release workflow**

In `celesta-studio/celesta-plugin-inochi2d`, on the branch of the open pull request that adds `release.yml` (maintainer confirms the push): in the `publish` job, remove the step that reads `.github/celesta-version` for the publish, the Celesta checkout, the attest step and the script step; add

```yaml
      - uses: celesta-studio/publish-plugin-action@<SHA of v1.0.0> # v1.0.0
        with:
          archives: registry
```

Keep `.github/celesta-version` (the build still reads it), the job's permissions and its `if`. Update `.github/workflows/actions.lock` with `gh actions-lock`, and the pull request's description where it names Celesta's script.

- [ ] **Step 5: Verify**

That pull request's CI passes. The composite action's first real run is the plugin's first release with `REGISTRY_PUBLISH` set: when it happens, read the publish job's log and summary, and the plugin's page on the registry. Until then, say plainly that the composite path has not run end to end.
