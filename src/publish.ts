import { PublishFailure, messageOf } from './errors.ts';
import { untrusted } from './log.ts';
import type { Body } from './multipart.ts';

/** The registry's answer; `status` is undefined when none came, and `text` then says why. */
export type Answer = { status: number | undefined; text: string };

/** What a publish needs from outside, so tests can stand in for the runner and the registry. */
export type Deps = {
  /** A new OIDC token for an audience. Called once per request. */
  token: (audience: string) => Promise<string>;
  post: (url: string, token: string, body: Body, contentType: string) => Promise<Answer>;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
};

const ATTEMPTS = 3;
// Answers that mean the request did not reach the registry's own code, so
// sending it again cannot meet a version an earlier attempt reserved.
const RETRY_STATUSES = new Set([502, 503, 504]);
const TIMEOUT_MS = 5 * 60_000;
const USER_AGENT = 'celesta-publish-plugin-action';

/** POST `body` to `url`. Never rejects: a request that fails or times out is an answer without a status. */
export async function send(url: string, token: string, body: Body, contentType: string, fetcher: typeof fetch = fetch): Promise<Answer> {
  try {
    const response = await fetcher(url, {
      method: 'POST',
      // A body of bytes is sent whole, with the Content-Length the registry requires.
      body,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': contentType, 'User-Agent': USER_AGENT },
      // A redirect is an answer like any other refusal: following one would
      // send the token on, or turn the POST into a GET whose 200 is no publish.
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return { status: response.status, text: await response.text() };
  } catch (error) {
    return { status: undefined, text: messageOf(error) };
  }
}

/** The `error` code of the registry's JSON answer, if it is one. */
function errorCode(text: string): unknown {
  try {
    const answer: unknown = JSON.parse(text);
    return typeof answer === 'object' && answer !== null && 'error' in answer ? answer.error : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Send one publish request, again when no answer came or a gateway failed,
 * each time with a new token. Resolves "published", or "exists" when the
 * registry already has the version; rejects with a PublishFailure otherwise.
 */
export async function publish(
  registry: string,
  audience: string,
  body: Body,
  contentType: string,
  deps: Deps,
): Promise<{ result: 'published' | 'exists'; text: string }> {
  const url = `${registry.replace(/\/+$/, '')}/api/v1/publish`;
  for (let attempt = 1; ; attempt += 1) {
    const { status, text } = await deps.post(url, await deps.token(audience), body, contentType);
    if (status !== undefined && status >= 200 && status < 300) return { result: 'published', text };
    if (status === 409 && errorCode(text) === 'version_exists') {
      if (attempt === 1) return { result: 'exists', text };
      // An earlier attempt may have reserved the version and failed, or
      // published it; a re-run of the job tells them apart.
      throw new PublishFailure(
        '409 version_exists after a retry: the earlier attempt may have published it, or left it pending. ' +
          'Re-run the job: a published version is then skipped',
        text,
      );
    }
    const answered = status === undefined ? 'no answer' : String(status);
    if ((status === undefined || RETRY_STATUSES.has(status)) && attempt < ATTEMPTS) {
      deps.log(`Attempt ${attempt} got ${answered}; retrying with a new token`);
      if (text !== '') deps.log(untrusted(text));
      await deps.sleep(10_000 * attempt);
      continue;
    }
    throw new PublishFailure(answered, text);
  }
}
