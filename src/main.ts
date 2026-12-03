// The action's entry. The runner's Node.js 24 runs this file as it is:
// TypeScript here is only syntax that can be erased, and imports name the
// .ts files.
import { setTimeout as sleep } from 'node:timers/promises';

import { PublishFailure } from './errors.ts';
import { readInputs } from './inputs.ts';
import { oidcToken } from './oidc.ts';
import { send } from './publish.ts';
import { run } from './run.ts';

try {
  process.exitCode = await run(readInputs(process.env), {
    token: (audience) => oidcToken(audience),
    post: (url, token, body, contentType) => send(url, token, body, contentType),
    sleep: (ms) => sleep(ms),
    log: (line) => console.log(line),
    summaryFile: process.env['GITHUB_STEP_SUMMARY'],
  });
} catch (error) {
  if (!(error instanceof PublishFailure)) throw error;
  console.log(`::error::${error.message}`);
  process.exitCode = 1;
}
