import { PublishFailure, messageOf } from './errors.ts';

const TIMEOUT_MS = 60_000;

/**
 * A new GitHub Actions OIDC token for `audience`, masked in the log before
 * it is returned. The registry accepts a token once, so each request gets
 * its own.
 */
export async function oidcToken(
  audience: string,
  env: NodeJS.ProcessEnv = process.env,
  fetcher: typeof fetch = fetch,
  log: (line: string) => void = console.log,
): Promise<string> {
  const url = env['ACTIONS_ID_TOKEN_REQUEST_URL'];
  const requestToken = env['ACTIONS_ID_TOKEN_REQUEST_TOKEN'];
  if (!url || !requestToken) {
    throw new PublishFailure('no OIDC token: run in GitHub Actions, in a job with `permissions: id-token: write`');
  }
  const separator = url.includes('?') ? '&' : '?';
  let token: unknown;
  try {
    const response = await fetcher(`${url}${separator}audience=${encodeURIComponent(audience)}`, {
      headers: { Authorization: `bearer ${requestToken}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`the runner answered ${response.status}`);
    const answer: unknown = await response.json();
    token = typeof answer === 'object' && answer !== null && 'value' in answer ? answer.value : undefined;
  } catch (error) {
    throw new PublishFailure(`no OIDC token: ${messageOf(error)}`);
  }
  if (typeof token !== 'string' || token === '') throw new PublishFailure("no OIDC token: the runner's answer has none");
  log(`::add-mask::${token}`);
  return token;
}
