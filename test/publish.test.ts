import { expect, test } from 'vitest';

import { PublishFailure } from '../src/errors.ts';
import { publish, send } from '../src/publish.ts';
import type { Answer, Deps } from '../src/publish.ts';
import { urlOf } from './helpers.ts';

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

type Call = { url: string; init: RequestInit | undefined };

test('sends the body with its headers', async () => {
  const calls: Call[] = [];
  const fetcher: typeof fetch = (input, init) => {
    calls.push({ url: urlOf(input), init });
    return Promise.resolve(new Response('{"ok":true}', { status: 201 }));
  };
  await expect(send('https://r.example/api/v1/publish', 't', body, contentType, fetcher)).resolves.toEqual({ status: 201, text: '{"ok":true}' });
  const init = calls[0]?.init;
  expect(calls[0]?.url).toBe('https://r.example/api/v1/publish');
  expect(init?.method).toBe('POST');
  expect(init?.body).toBe(body);
  expect(init?.signal).toBeInstanceOf(AbortSignal);
  const headers = new Headers(init?.headers);
  expect(headers.get('authorization')).toBe('Bearer t');
  expect(headers.get('content-type')).toBe(contentType);
  expect(headers.get('user-agent')).toBe('celesta-publish-plugin-action');
});

test('a thrown fetch is no answer', async () => {
  const fetcher: typeof fetch = () => Promise.reject(new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND r.example') }));
  const answer = await send('https://r.example/x', 'secret-token', body, contentType, fetcher);
  expect(answer.status).toBeUndefined();
  expect(answer.text).toContain('fetch failed');
  expect(answer.text).toContain('ENOTFOUND');
  expect(answer.text).not.toContain('secret-token');
});

test('an answer whose body breaks off is no answer', async () => {
  const broken = new Response(
    new ReadableStream({
      start(controller) {
        controller.error(new Error('socket hang up'));
      },
    }),
    { status: 200 },
  );
  const answer = await send('https://r.example/x', 't', body, contentType, () => Promise.resolve(broken));
  expect(answer.status).toBeUndefined();
  expect(answer.text).toContain('socket hang up');
});

test('an error answer is returned, not thrown', async () => {
  const fetcher: typeof fetch = () => Promise.resolve(new Response('{"error":"not_owner"}', { status: 403 }));
  await expect(send('https://r.example/x', 't', body, contentType, fetcher)).resolves.toEqual({ status: 403, text: '{"error":"not_owner"}' });
});

test('the real fetch sends a Content-Length', async () => {
  const { createServer } = await import('node:http');
  const seen: { length: string | undefined; received: number }[] = [];
  const server = createServer((request, response) => {
    let received = 0;
    request.on('data', (chunk: Buffer) => (received += chunk.length));
    request.on('end', () => {
      seen.push({ length: request.headers['content-length'], received });
      response.writeHead(201).end('ok');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    await expect(send(`http://127.0.0.1:${address.port}/api/v1/publish`, 't', body, contentType)).resolves.toEqual({ status: 201, text: 'ok' });
    expect(seen).toEqual([{ length: String(body.length), received: body.length }]);
  } finally {
    server.close();
  }
});

test('a redirect is an answer, and is not followed', async () => {
  const { createServer } = await import('node:http');
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    request.resume();
    request.on('end', () => {
      if (request.url === '/api/v1/publish') response.writeHead(302, { location: '/elsewhere' }).end('moved');
      else response.writeHead(200).end('ok');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    const answer = await send(`http://127.0.0.1:${address.port}/api/v1/publish`, 't', body, contentType);
    expect(answer).toEqual({ status: 302, text: 'moved' });
    expect(requests).toEqual(['POST /api/v1/publish']);
  } finally {
    server.close();
  }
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
