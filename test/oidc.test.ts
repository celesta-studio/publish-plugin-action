import { expect, test } from 'vitest';

import { PublishFailure } from '../src/errors.ts';
import { oidcToken } from '../src/oidc.ts';
import { urlOf } from './helpers.ts';

const audience = 'https://registry.celesta.studio';

type Call = { url: string; init: RequestInit | undefined };

function runner(response: Response): { calls: Call[]; fetcher: typeof fetch; lines: string[]; log: (line: string) => void } {
  const calls: Call[] = [];
  const lines: string[] = [];
  const fetcher: typeof fetch = (input, init) => {
    calls.push({ url: urlOf(input), init });
    return Promise.resolve(response);
  };
  return { calls, fetcher, lines, log: (line) => lines.push(line) };
}

const env = {
  ACTIONS_ID_TOKEN_REQUEST_URL: 'https://runner.example/token?api-version=2',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'req',
};

test('asks the runner for a token for the audience', async () => {
  const { calls, fetcher, log } = runner(Response.json({ value: 'the-token' }));
  await expect(oidcToken(audience, env, fetcher, log)).resolves.toBe('the-token');
  expect(calls).toHaveLength(1);
  expect(calls[0]?.url).toBe('https://runner.example/token?api-version=2&audience=https%3A%2F%2Fregistry.celesta.studio');
  expect(new Headers(calls[0]?.init?.headers).get('authorization')).toBe('bearer req');
});

test('a URL without a query gets one', async () => {
  const { calls, fetcher, log } = runner(Response.json({ value: 't' }));
  await oidcToken(audience, { ...env, ACTIONS_ID_TOKEN_REQUEST_URL: 'https://runner.example/token' }, fetcher, log);
  expect(calls[0]?.url).toBe('https://runner.example/token?audience=https%3A%2F%2Fregistry.celesta.studio');
});

test('the token is masked before it is returned', async () => {
  const { fetcher, lines, log } = runner(Response.json({ value: 'the-token' }));
  await oidcToken(audience, env, fetcher, log);
  expect(lines).toEqual(['::add-mask::the-token']);
});

test("without the runner's variables it fails, and asks for nothing", async () => {
  const { calls, fetcher, log } = runner(Response.json({ value: 't' }));
  const asked = oidcToken(audience, { ACTIONS_ID_TOKEN_REQUEST_URL: env.ACTIONS_ID_TOKEN_REQUEST_URL }, fetcher, log);
  await expect(asked).rejects.toThrow(PublishFailure);
  await expect(asked).rejects.toThrow(/`permissions: id-token: write`/);
  expect(calls).toHaveLength(0);
});

test('an answer that is not 200 fails with its status', async () => {
  const { fetcher, lines, log } = runner(new Response('denied', { status: 403 }));
  const asked = oidcToken(audience, env, fetcher, log);
  await expect(asked).rejects.toThrow(PublishFailure);
  await expect(asked).rejects.toThrow(/403/);
  expect(lines).toEqual([]);
});

test('an answer without a token fails', async () => {
  const { fetcher, log } = runner(Response.json({ count: 1 }));
  await expect(oidcToken(audience, env, fetcher, log)).rejects.toThrow(PublishFailure);
});

test('a request that cannot be made fails as a PublishFailure', async () => {
  const fetcher: typeof fetch = () => Promise.reject(new TypeError('fetch failed'));
  await expect(oidcToken(audience, env, fetcher, () => {})).rejects.toThrow(PublishFailure);
});
