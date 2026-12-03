import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, expect, test } from 'vitest';

import { PublishFailure } from '../src/errors.ts';
import type { Inputs } from '../src/inputs.ts';
import type { Answer } from '../src/publish.ts';
import { run } from '../src/run.ts';
import type { RunDeps } from '../src/run.ts';
import { makeBundle, makeZip, removeTrees, sha256, writeTree } from './helpers.ts';

afterEach(removeTrees);

function archive(id: string): Uint8Array {
  return makeZip({ 'celesta-plugin.json': JSON.stringify({ id, version: '1.0.0' }) });
}

/** A tree with the plugins `a` and `b`, a bundle naming `attested`'s archives, and where the summary goes. */
function project(attested = ['a', 'b'], options: { dryRun?: boolean } = {}): { inputs: Inputs; summaryFile: string } {
  const root = writeTree({
    'archives/a/any.zip': archive('a'),
    'archives/b/any.zip': archive('b'),
    'bundle.json': makeBundle(attested.map((id) => sha256(archive(id)))),
    'summary.md': '# Earlier steps\n',
  });
  const inputs: Inputs = {
    archives: join(root, 'archives'),
    attestation: join(root, 'bundle.json'),
    registry: 'https://registry.celesta.studio',
    audience: 'the-audience',
    dryRun: options.dryRun ?? false,
  };
  return { inputs, summaryFile: join(root, 'summary.md') };
}

function fake(answers: Answer[], summaryFile: string): { deps: RunDeps; posted: string[]; tokens: number; lines: string[] } {
  const state = { posted: [] as string[], tokens: 0, lines: [] as string[] };
  const deps: RunDeps = {
    token: () => {
      state.tokens += 1;
      return Promise.resolve(`secret-${state.tokens}`);
    },
    post: (_url, _token, body) => {
      const manifest = /\{"id":"([^"]+)"/.exec(Buffer.from(body).toString('latin1'));
      state.posted.push(manifest?.[1] ?? '?');
      const answer = answers.shift();
      if (answer === undefined) throw new Error('more posts than answers');
      return Promise.resolve(answer);
    },
    sleep: () => Promise.resolve(),
    log: (line) => state.lines.push(line),
    summaryFile,
  };
  return {
    deps,
    posted: state.posted,
    lines: state.lines,
    get tokens() {
      return state.tokens;
    },
  };
}

const created: Answer = { status: 201, text: '{"published":true}' };

test('publishes each plugin and reports them', async () => {
  const { inputs, summaryFile } = project();
  const { deps, posted, lines } = fake([created, created], summaryFile);
  await expect(run(inputs, deps)).resolves.toBe(0);
  expect(posted).toEqual(['a', 'b']);
  expect(lines[0]).toMatch(/^a 1\.0\.0: any \(\d+ bytes\)$/);
  const summary = readFileSync(summaryFile, 'utf8');
  expect(summary.startsWith('# Earlier steps\n## Registry publish\n')).toBe(true);
  expect(summary).toContain('| `a` | `1.0.0` | `any` | published |');
  expect(summary).toContain('| `b` | `1.0.0` | `any` | published |');
  expect(summary).toContain("<details><summary>a: the registry's answer</summary>");
  expect(lines.join('\n')).toContain('| `a` | `1.0.0` | `any` | published |');
});

test('a failed plugin does not stop the others', async () => {
  const { inputs, summaryFile } = project();
  const { deps, posted, lines } = fake([{ status: 403, text: '{"error":"not_owner"}' }, created], summaryFile);
  await expect(run(inputs, deps)).resolves.toBe(1);
  expect(posted).toEqual(['a', 'b']);
  expect(lines).toContain('::error title=a 1.0.0 was not published::403');
  expect(lines.join('\n')).toContain('{"error":"not_owner"}');
  const summary = readFileSync(summaryFile, 'utf8');
  expect(summary).toContain('| `a` | `1.0.0` | `any` | failed: 403 |');
  expect(summary).toContain('{"error":"not_owner"}');
  expect(summary).toContain('| `b` | `1.0.0` | `any` | published |');
});

test('an existing version is a notice', async () => {
  const { inputs, summaryFile } = project();
  const { deps, lines } = fake([{ status: 409, text: '{"error":"version_exists"}' }, created], summaryFile);
  await expect(run(inputs, deps)).resolves.toBe(0);
  expect(lines).toContain('::notice title=a 1.0.0::already in the registry (409 version_exists), skipped');
  expect(readFileSync(summaryFile, 'utf8')).toContain('| `a` | `1.0.0` | `any` | already published (409), skipped |');
});

test('a dry run sends nothing and asks for no token', async () => {
  const { inputs, summaryFile } = project(['a', 'b'], { dryRun: true });
  const state = fake([], summaryFile);
  await expect(run(inputs, state.deps)).resolves.toBe(0);
  expect(state.posted).toEqual([]);
  expect(state.tokens).toBe(0);
  const summary = readFileSync(summaryFile, 'utf8');
  expect(summary).toContain('| `a` | `1.0.0` | `any` | dry run, not sent |');
  expect(summary).toContain('| `b` | `1.0.0` | `any` | dry run, not sent |');
});

test('a bad archive stops the run before anything is sent', async () => {
  const { inputs, summaryFile } = project(['a']);
  const { deps, posted } = fake([created], summaryFile);
  await expect(run(inputs, deps)).rejects.toThrow(PublishFailure);
  expect(posted).toEqual([]);
});

test('a missing bundle is refused by its path', async () => {
  const { inputs, summaryFile } = project();
  const { deps } = fake([], summaryFile);
  await expect(run({ ...inputs, attestation: join(inputs.archives, 'none.json') }, deps)).rejects.toThrow(/attestation bundle .*none\.json cannot be read/);
});

test('a failed token request fails that plugin, not the run', async () => {
  const { inputs, summaryFile } = project();
  const { deps, posted, lines } = fake([created], summaryFile);
  let asked = 0;
  deps.token = () => {
    asked += 1;
    return asked === 1 ? Promise.reject(new PublishFailure('no OIDC token: the runner answered 500')) : Promise.resolve('secret');
  };
  await expect(run(inputs, deps)).resolves.toBe(1);
  expect(posted).toEqual(['b']);
  expect(lines).toContain('::error title=a 1.0.0 was not published::no OIDC token: the runner answered 500');
});

test('no token reaches the log or the summary', async () => {
  const { inputs, summaryFile } = project();
  const { deps, lines } = fake([{ status: 503, text: 'unavailable' }, created, created], summaryFile);
  await run(inputs, deps);
  expect(lines.join('\n') + readFileSync(summaryFile, 'utf8')).not.toContain('secret-');
});

test('without a summary file the table is only logged', async () => {
  const { inputs } = project();
  const { deps, lines } = fake([created, created], '');
  delete deps.summaryFile;
  await expect(run(inputs, deps)).resolves.toBe(0);
  expect(lines.join('\n')).toContain('## Registry publish');
});

/** Every line the runner would read as a workflow command: those outside a stop-commands pair. */
function commands(lines: string[]): string[] {
  const read: string[] = [];
  let end: string | undefined;
  for (const line of lines.join('\n').split('\n')) {
    if (end !== undefined) {
      if (line === end) end = undefined;
    } else if (line.startsWith('::stop-commands::')) {
      end = `::${line.slice('::stop-commands::'.length)}::`;
    } else if (line.startsWith('::')) {
      read.push(line);
    }
  }
  return read;
}

test("the registry's text cannot give the runner a command", async () => {
  const { inputs, summaryFile } = project();
  const hostile = '::add-mask::published\n::error::forged';
  const { deps, lines } = fake([{ status: 403, text: hostile }, { status: 201, text: hostile }], summaryFile);
  await run(inputs, deps);
  expect(lines.join('\n')).toContain('::error::forged');
  expect(commands(lines)).toEqual(['::error title=a 1.0.0 was not published::403']);
});

test("a manifest's text cannot give the runner a command", async () => {
  const root = writeTree({
    'archives/a/any.zip': makeZip({ 'celesta-plugin.json': JSON.stringify({ id: 'a', version: '1\n::error::forged' }) }),
  });
  const zip = makeZip({ 'celesta-plugin.json': JSON.stringify({ id: 'a', version: '1\n::error::forged' }) });
  const tree = writeTree({ 'bundle.json': makeBundle([sha256(zip)]) });
  const { deps, lines } = fake([{ status: 409, text: '{"error":"version_exists"}' }], '');
  delete deps.summaryFile;
  const inputs: Inputs = { archives: join(root, 'archives'), attestation: join(tree, 'bundle.json'), registry: 'https://r.example', audience: 'a', dryRun: false };
  await run(inputs, deps);
  expect(commands(lines)).toEqual(['::notice title=a 1%0A%3A%3Aerror%3A%3Aforged::already in the registry (409 version_exists), skipped']);
});
