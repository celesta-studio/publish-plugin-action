import { appendFileSync, readFileSync } from 'node:fs';

import { bundleSubjects } from './bundle.ts';
import { PublishFailure, messageOf } from './errors.ts';
import type { Inputs } from './inputs.ts';
import { commandData, commandProperty, oneLine, untrusted } from './log.ts';
import { multipart, publishParts } from './multipart.ts';
import { readPlugins } from './plugin.ts';
import { publish } from './publish.ts';
import type { Deps } from './publish.ts';
import { summary } from './summary.ts';
import type { Row } from './summary.ts';

/** `summaryFile` is the job summary (`GITHUB_STEP_SUMMARY`), when there is one. */
export type RunDeps = Deps & { summaryFile?: string };

/**
 * Check every plugin's archives against the bundle, then publish each
 * plugin with one request. A plugin that fails does not stop the others.
 * Resolves the exit code: 1 when any plugin failed. Rejects with a
 * PublishFailure, before anything is sent, when an archive or the bundle is
 * not as it must be.
 */
export async function run(inputs: Inputs, deps: RunDeps): Promise<number> {
  let bundle: Buffer;
  try {
    bundle = readFileSync(inputs.attestation);
  } catch (error) {
    throw new PublishFailure(`the attestation bundle ${inputs.attestation} cannot be read: ${messageOf(error)}`);
  }
  const plugins = readPlugins(inputs.archives, bundleSubjects(bundle));

  const rows: Row[] = [];
  let failed = false;
  for (const plugin of plugins) {
    const { id, version } = plugin;
    const targets = plugin.archives.map((archive) => archive.target);
    const { body, contentType } = multipart(publishParts(plugin, bundle));
    deps.log(oneLine(`${id} ${version}: ${targets.join(', ')} (${body.length} bytes)`));
    if (inputs.dryRun) {
      rows.push({ id, version, targets, result: 'dry run, not sent', body: '' });
      continue;
    }
    try {
      const { result, text } = await publish(inputs.registry, inputs.audience, body, contentType, deps);
      if (result === 'exists') {
        deps.log(`::notice title=${commandProperty(`${id} ${version}`)}::already in the registry (409 version_exists), skipped`);
        rows.push({ id, version, targets, result: 'already published (409), skipped', body: '' });
      } else {
        if (text !== '') deps.log(untrusted(text));
        rows.push({ id, version, targets, result: 'published', body: text });
      }
    } catch (error) {
      if (!(error instanceof PublishFailure)) throw error;
      deps.log(`::error title=${commandProperty(`${id} ${version} was not published`)}::${commandData(error.message)}`);
      if (error.body !== '') deps.log(untrusted(error.body));
      rows.push({ id, version, targets, result: `failed: ${error.message}`, body: error.body });
      failed = true;
    }
  }

  const text = summary(rows);
  // The table holds the registry's answers, so the runner must read no command in it.
  deps.log(untrusted(text));
  if (deps.summaryFile) appendFileSync(deps.summaryFile, text);
  return failed ? 1 : 0;
}
