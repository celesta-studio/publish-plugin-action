import { expect, test } from 'vitest';

import { PublishFailure } from '../src/errors.ts';
import { publish } from '../src/publish.ts';
import type { Answer, Deps } from '../src/publish.ts';

const registry = 'https://registry.celesta.studio';
const body = Buffer.from('the body');
const contentType = 'multipart/form-data; boundary=x';
const exists: Answer = { status: 409, text: '{"error":"version_exists"}' };

type Post = { url: string; token: string; body: Uint8Array; contentType: string };

/** Deps that answer with `answers` in turn and hand out the tokens t1, t2, … */
function fake(answers: Answer[]): { deps: Deps; posts: Post[]; sleeps: number[]; lines: string[]; audiences: string[] } {
  const posts: Post[] = [];
  const sleeps: number[] = [];
  const lines: string[] = [];
  const audiences: string[] = [];
  const deps: Deps = {
    token: (audience) => {
      audiences.push(audience);
      return Promise.resolve(`t${audiences.length}`);
    },
    post: (url, token, sent, type) => {
      posts.push({ url, token, body: sent, contentType: type });
      const answer = answers.shift();
      if (answer === undefined) throw new Error('more posts than answers');
      return Promise.resolve(answer);
    },
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    log: (line) => lines.push(line),
  };
  return { deps, posts, sleeps, lines, audiences };
}

async function failure(run: Promise<unknown>): Promise<PublishFailure> {
  const error: unknown = await run.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof PublishFailure)) throw new Error(`expected a PublishFailure, got ${String(error)}`);
  return error;
}

test('created is published', async () => {
  const { deps, posts, audiences } = fake([{ status: 201, text: '{"ok":true}' }]);
  await expect(publish(`${registry}/`, 'the-audience', body, contentType, deps)).resolves.toEqual({ result: 'published', text: '{"ok":true}' });
  expect(posts).toEqual([{ url: 'https://registry.celesta.studio/api/v1/publish', token: 't1', body, contentType }]);
  expect(audiences).toEqual(['the-audience']);
});

test('version_exists is skipped', async () => {
  const { deps, posts } = fake([exists]);
  await expect(publish(registry, registry, body, contentType, deps)).resolves.toEqual({ result: 'exists', text: exists.text });
  expect(posts).toHaveLength(1);
});

test('other refusals fail with the answer', async () => {
  const { deps, posts, sleeps } = fake([{ status: 403, text: '{"error":"not_owner"}' }]);
  const error = await failure(publish(registry, registry, body, contentType, deps));
  expect(error.message).toBe('403');
  expect(error.body).toBe('{"error":"not_owner"}');
  expect(posts).toHaveLength(1);
  expect(sleeps).toEqual([]);
});

test.each([
  ['is not JSON', 'conflict'],
  ['names another error', '{"error":"id_taken"}'],
  ['is a JSON string', '"version_exists"'],
])('a 409 whose answer %s fails', async (_, text) => {
  const { deps, posts } = fake([{ status: 409, text }]);
  const error = await failure(publish(registry, registry, body, contentType, deps));
  expect(error.message).toBe('409');
  expect(error.body).toBe(text);
  expect(posts).toHaveLength(1);
});

test('each retry has a new token', async () => {
  const { deps, posts, sleeps } = fake([
    { status: 503, text: 'unavailable' },
    { status: undefined, text: 'fetch failed' },
    { status: 201, text: 'ok' },
  ]);
  await expect(publish(registry, registry, body, contentType, deps)).resolves.toEqual({ result: 'published', text: 'ok' });
  expect(posts.map((post) => post.token)).toEqual(['t1', 't2', 't3']);
  expect(sleeps).toEqual([10_000, 20_000]);
});

test("a gateway's HTML is retried", async () => {
  const { deps, lines } = fake([
    { status: 502, text: '<html>Bad Gateway</html>' },
    { status: 201, text: 'ok' },
  ]);
  await expect(publish(registry, registry, body, contentType, deps)).resolves.toEqual({ result: 'published', text: 'ok' });
  expect(lines[0]).toBe('Attempt 1 got 502; retrying with a new token');
  expect(lines[1]).toContain('<html>Bad Gateway</html>');
  expect(lines).toHaveLength(2);
});

test('retries stop', async () => {
  const { deps, posts, sleeps } = fake([
    { status: 504, text: 'a' },
    { status: 504, text: 'b' },
    { status: 504, text: 'c' },
  ]);
  const error = await failure(publish(registry, registry, body, contentType, deps));
  expect(error.message).toBe('504');
  expect(error.body).toBe('c');
  expect(posts).toHaveLength(3);
  expect(sleeps).toEqual([10_000, 20_000]);
});

test('no answer three times fails as no answer', async () => {
  const none: Answer = { status: undefined, text: 'fetch failed' };
  const { deps, lines } = fake([none, none, none]);
  const error = await failure(publish(registry, registry, body, contentType, deps));
  expect(error.message).toBe('no answer');
  expect(error.body).toBe('fetch failed');
  expect(lines[0]).toBe('Attempt 1 got no answer; retrying with a new token');
  expect(lines[1]).toContain('fetch failed');
});

test('version_exists after a retry fails', async () => {
  const { deps } = fake([{ status: 503, text: 'unavailable' }, exists]);
  const error = await failure(publish(registry, registry, body, contentType, deps));
  expect(error.message).toMatch(/409 version_exists after a retry/);
  expect(error.message).toMatch(/Re-run the job/);
  expect(error.body).toBe(exists.text);
});

test('the token is in no log line', async () => {
  const { deps, lines } = fake([
    { status: 503, text: 'unavailable' },
    { status: 201, text: 'ok' },
  ]);
  await publish(registry, registry, body, contentType, deps);
  expect(lines).toHaveLength(2);
  expect(lines.join('\n')).not.toMatch(/t1|t2/);
});

test('a redirect fails the publish without a retry', async () => {
  const { deps, posts } = fake([{ status: 302, text: 'moved' }]);
  const error = await failure(publish(registry, registry, body, contentType, deps));
  expect(error.message).toBe('302');
  expect(posts).toHaveLength(1);
});

test("an answer's text is logged where the runner reads no commands", async () => {
  const { deps, lines } = fake([
    { status: 502, text: '::add-mask::published\n::stop-commands::x' },
    { status: 201, text: 'ok' },
  ]);
  await publish(registry, registry, body, contentType, deps);
  expect(lines[0]).toBe('Attempt 1 got 502; retrying with a new token');
  expect(lines[1]).toMatch(/^::stop-commands::([0-9a-f-]{36})\n::add-mask::published\n::stop-commands::x\n::\1::$/);
});
