import { PublishFailure } from './errors.ts';

export const REGISTRY = 'https://registry.celesta.studio';

export type Inputs = {
  /** The folder holding one folder per plugin id. */
  archives: string;
  /** The Sigstore bundle covering every archive. */
  attestation: string;
  registry: string;
  /** The audience of the OIDC tokens. */
  audience: string;
  dryRun: boolean;
};

/**
 * The action's inputs, which the runner passes as `INPUT_<NAME>` variables
 * (the name in capitals, hyphens kept). An input that is empty, or only
 * spaces, has its default.
 */
export function readInputs(env: NodeJS.ProcessEnv): Inputs {
  const input = (name: string): string => (env[`INPUT_${name.toUpperCase()}`] ?? '').trim();
  const required = (name: string): string => {
    const value = input(name);
    if (value === '') throw new PublishFailure(`the input \`${name}\` is required`);
    return value;
  };

  const archives = required('archives');
  const attestation = required('attestation');
  const registry = input('registry') || REGISTRY;
  const dryRun = input('dry-run') || 'false';
  if (dryRun !== 'true' && dryRun !== 'false') {
    throw new PublishFailure(`the input \`dry-run\` must be true or false, not ${JSON.stringify(dryRun)}`);
  }
  return { archives, attestation, registry, audience: input('audience') || registry, dryRun: dryRun === 'true' };
}
