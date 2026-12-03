# publish-plugin-action

Publishes a [Celesta](https://github.com/celesta-studio/Celesta) plugin to
[registry.celesta.studio](https://registry.celesta.studio) from GitHub
Actions.

The action attests your plugin's archives (a Sigstore build provenance
attestation), then sends each plugin's manifest, archives and attestation to
the registry, signed in with the workflow's own OIDC token. There are no
secrets to store.

## Before you start

- **Register the workflow.** Sign in to the registry with GitHub, claim your
  publisher name, and register the repository and the workflow file that
  will publish each plugin id (`<publisher>.<name>`). The registry accepts a
  publish only from a workflow registered for that id.
- **The repository must be public.** The registry requires an attestation of
  every archive, and takes attestations only from public repositories.
- **Not from pull requests.** The registry refuses runs triggered by
  `pull_request` and `pull_request_target`.

## Usage

```yaml
jobs:
  publish:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write      # the registry's sign-in, and the attestation's signature
      attestations: write  # the attestation
    steps:
      # dist/<plugin id>/<target>.zip, built by earlier jobs
      - uses: actions/download-artifact@v8
        with:
          path: dist
          merge-multiple: true

      - uses: celesta-studio/publish-plugin-action@v1
        with:
          archives: dist
```

### The archives folder

```
dist/
  yourname.demo/           one folder per plugin, named after its id
    linux-x86_64.zip       one archive per target, named after the target
    macos-aarch64.zip
    windows-x86_64.zip
```

A plugin with no program of its own has one archive, `any.zip`.

Each archive holds the plugin directory's contents at its root, with
`celesta-plugin.json` among them. All of a plugin's archives must carry the
same `celesta-plugin.json`, byte for byte, and its `id` must be the folder's
name. The action checks this, and that the attestation names every archive,
before it sends anything.

### Inputs

| Input | Default | |
|---|---|---|
| `archives` | (required) | The folder described above. |
| `registry` | `https://registry.celesta.studio` | Registry URL. |
| `audience` | the registry URL | Audience of the OIDC token. |

### What a run does

Each plugin is one request. For each, the log and the job summary say what
happened:

- **published**: the registry took the version. It becomes visible once the
  registry's automated checks pass.
- **already published, skipped**: the registry has this version
  (`409 version_exists`). Versions are immutable, so a re-run after a
  partial failure publishes only what is left.
- **failed**: with the registry's answer. The other plugins are still
  tried, and the step fails at the end.

A request that gets no answer within 8 minutes, or gets 502, 503 or 504, is
sent again, up to three attempts in all, each with a new token (the registry
accepts a token once). A redirect is not followed; it fails the plugin.

`registry` must be an `https` URL.

## Making the attestation yourself

`celesta-studio/publish-plugin-action/publish` is the second half alone, for
a workflow that already attests its archives:

```yaml
      - id: attest
        uses: actions/attest-build-provenance@v4
        with:
          subject-path: dist/*/*.zip

      - uses: celesta-studio/publish-plugin-action/publish@v1
        with:
          archives: dist
          attestation: ${{ steps.attest.outputs.bundle-path }}
```

It takes the inputs above, and:

| Input | Default | |
|---|---|---|
| `attestation` | (required) | Path of the Sigstore bundle that names every archive as a subject. One bundle may cover all of them. |
| `dry-run` | `false` | Check the archives and the bundle, and send nothing. Needs no `id-token` permission. |

The attestation must come from the same workflow run that publishes: the
registry compares its workflow, commit and run with the token's.

## Requirements

- A runner with Node.js 24 for actions and the `$/` self repository
  reference: GitHub-hosted runners, or a self-hosted runner 2.336.0 or
  newer. GitHub Enterprise Server is not supported.
- The `publish` action is tested on Linux, macOS and Windows runners. The
  whole action, with its attestation step, is tested on Linux, where a
  publish job usually runs.

## Pinning

To pin by commit, as GitHub recommends for third-party actions:

```yaml
      - uses: celesta-studio/publish-plugin-action@<commit SHA> # v1.0.0
```

The commit pins everything this repository runs. The one action it uses in
turn, `actions/attest-build-provenance`, is pinned by commit in
`action.yml`.

## Development

The action has no build step and no runtime dependencies. The runner's
Node.js runs the TypeScript in `src/` as it is, by stripping the types, so
the sources use only syntax that can be erased (no `enum`, `namespace` or
constructor parameter properties) and import each other by their `.ts`
names.

```bash
mise install       # Node.js 24 and pnpm
pnpm install       # the linter and the test runner only
pnpm run lint      # oxlint, with type checking
pnpm test          # Vitest
```

To try a dry run locally:

```bash
node test/e2e/make-fixture.ts /tmp/e2e
env INPUT_ARCHIVES=/tmp/e2e/archives INPUT_ATTESTATION=/tmp/e2e/bundle.json INPUT_DRY-RUN=true node src/main.ts
```

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or
[MIT license](LICENSE-MIT) at your option.
