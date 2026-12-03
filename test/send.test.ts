import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

import { afterEach, expect, test } from 'vitest';

import { send } from '../src/publish.ts';

const body = Buffer.from('the body');
const contentType = 'multipart/form-data; boundary=x';

type Seen = { method: string | undefined; path: string | undefined; headers: IncomingMessage['headers']; body: Buffer };

let server: Server | undefined;

afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = undefined;
});

/** A server on this machine that answers each request with `answer`; resolves its URL and what it saw. */
async function serve(answer: (request: Seen, response: ServerResponse) => void): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const started = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const record = { method: request.method, path: request.url, headers: request.headers, body: Buffer.concat(chunks) };
      seen.push(record);
      answer(record, response);
    });
  });
  server = started;
  await new Promise<void>((resolve) => started.listen(0, '127.0.0.1', resolve));
  const address = started.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return { url: `http://127.0.0.1:${address.port}`, seen };
}

test('sends the body with its headers and its length', async () => {
  const { url, seen } = await serve((_, response) => response.writeHead(201).end('{"ok":true}'));
  await expect(send(`${url}/api/v1/publish`, 't', body, contentType)).resolves.toEqual({ status: 201, text: '{"ok":true}' });
  expect(seen).toHaveLength(1);
  expect(seen[0]?.method).toBe('POST');
  expect(seen[0]?.path).toBe('/api/v1/publish');
  expect(seen[0]?.body).toEqual(body);
  expect(seen[0]?.headers['content-length']).toBe(String(body.length));
  expect(seen[0]?.headers['transfer-encoding']).toBeUndefined();
  expect(seen[0]?.headers.authorization).toBe('Bearer t');
  expect(seen[0]?.headers['content-type']).toBe(contentType);
  expect(seen[0]?.headers['user-agent']).toBe('celesta-publish-plugin-action');
});

test('an error answer is returned, not thrown', async () => {
  const { url } = await serve((_, response) => response.writeHead(403).end('{"error":"not_owner"}'));
  await expect(send(`${url}/x`, 't', body, contentType)).resolves.toEqual({ status: 403, text: '{"error":"not_owner"}' });
});

test('a redirect is an answer, and is not followed', async () => {
  const { url, seen } = await serve((_, response) => response.writeHead(302, { location: '/elsewhere' }).end('moved'));
  await expect(send(`${url}/api/v1/publish`, 't', body, contentType)).resolves.toEqual({ status: 302, text: 'moved' });
  expect(seen.map((request) => `${request.method} ${request.path}`)).toEqual(['POST /api/v1/publish']);
});

test('a refused connection is no answer', async () => {
  const { url } = await serve((_, response) => response.end());
  server?.close();
  const answer = await send(`${url}/x`, 'secret-token', body, contentType);
  expect(answer.status).toBeUndefined();
  expect(answer.text).toContain('ECONNREFUSED');
  expect(answer.text).not.toContain('secret-token');
});

test('an answer that breaks off is no answer', async () => {
  const { url } = await serve((_, response) => {
    response.writeHead(200, { 'content-length': '100' });
    response.write('partial');
    response.destroy();
  });
  const answer = await send(`${url}/x`, 't', body, contentType);
  expect(answer.status).toBeUndefined();
  expect(answer.text).not.toBe('');
});

test('no answer in time is no answer', { timeout: 3000 }, async () => {
  const { url } = await serve(() => {});
  const answer = await send(`${url}/x`, 't', body, contentType, 100);
  expect(answer.status).toBeUndefined();
  expect(answer.text).toMatch(/no answer within 0\.1 s/);
});

test('an answer that stalls is no answer', { timeout: 3000 }, async () => {
  const { url } = await serve((_, response) => {
    response.writeHead(200);
    response.write('partial');
  });
  const answer = await send(`${url}/x`, 't', body, contentType, 100);
  expect(answer.status).toBeUndefined();
});

test('a URL that is neither http nor https is no answer', async () => {
  const answer = await send('ftp://r.example/x', 't', body, contentType);
  expect(answer.status).toBeUndefined();
});
