import http from 'node:http';
import https from 'node:https';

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
// Answers after which the registry holds nothing of the request, so sending
// it again cannot meet a version an earlier attempt reserved.
const RETRY_STATUSES = new Set([502, 503, 504]);
// The registry answers within about 5 minutes: it checks the archives before
// it answers, and gives that up with a 503 by then. Waiting longer than it
// does lets that 503 arrive, where giving up first would leave the request's
// outcome unknown. Global `fetch` cannot wait this long for an answer's
// headers, hence node:https.
const TIMEOUT_MS = 8 * 60_000;
const USER_AGENT = 'celesta-publish-plugin-action';

/**
 * POST `body` to `url`, and wait `timeoutMs` at most for the whole answer.
 * Never rejects: a request that fails or runs out of time is an answer
 * without a status. A redirect is an answer like any other, and is not
 * followed: that would send the token on, or turn the POST into a GET whose
 * 200 is no publish.
 */
export function send(url: string, token: string, body: Body, contentType: string, timeoutMs: number = TIMEOUT_MS): Promise<Answer> {
  return new Promise((resolve) => {
    const none = (why: unknown): void => resolve({ status: undefined, text: messageOf(why) });
    let post: typeof https.request;
    try {
      const { protocol } = new URL(url);
      if (protocol !== 'https:' && protocol !== 'http:') throw new Error(`${url} is neither an https nor an http URL`);
      post = protocol === 'https:' ? https.request : http.request;
    } catch (error) {
      none(error);
      return;
    }
    const request = post(
      url,
      {
        method: 'POST',
        // The body is whole, so its length is stated, which the registry requires.
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': contentType,
          'Content-Length': body.length,
          'User-Agent': USER_AGENT,
        },
        signal: AbortSignal.timeout(timeoutMs),
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
        response.on('error', none);
      },
    );
    request.on('error', (error) => {
      none(error.name === 'TimeoutError' || error.name === 'AbortError' ? new Error(`no answer within ${timeoutMs / 1000} s`) : error);
    });
    request.end(body);
  });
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
