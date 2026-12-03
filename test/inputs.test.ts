import { expect, test } from 'vitest';

import { PublishFailure } from '../src/errors.ts';
import { readInputs } from '../src/inputs.ts';

const required = { INPUT_ARCHIVES: 'dist', INPUT_ATTESTATION: 'bundle.json' };

test('the defaults', () => {
  expect(readInputs(required)).toEqual({
    archives: 'dist',
    attestation: 'bundle.json',
    registry: 'https://registry.celesta.studio',
    audience: 'https://registry.celesta.studio',
    dryRun: false,
  });
});

test('an empty input is its default', () => {
  const inputs = readInputs({ ...required, INPUT_REGISTRY: '', INPUT_AUDIENCE: '  ', 'INPUT_DRY-RUN': '' });
  expect(inputs.registry).toBe('https://registry.celesta.studio');
  expect(inputs.audience).toBe('https://registry.celesta.studio');
  expect(inputs.dryRun).toBe(false);
});

test('the audience follows the registry unless given', () => {
  expect(readInputs({ ...required, INPUT_REGISTRY: 'https://r.example' }).audience).toBe('https://r.example');
  expect(readInputs({ ...required, INPUT_REGISTRY: 'https://r.example', INPUT_AUDIENCE: 'aud' }).audience).toBe('aud');
});

test('inputs are trimmed', () => {
  expect(readInputs({ INPUT_ARCHIVES: ' dist\n', INPUT_ATTESTATION: ' b.json ' })).toMatchObject({ archives: 'dist', attestation: 'b.json' });
});

test.each(['archives', 'attestation'])('a missing %s input is refused', (name) => {
  const env: Record<string, string> = { ...required };
  delete env[`INPUT_${name.toUpperCase()}`];
  expect(() => readInputs(env)).toThrow(PublishFailure);
  expect(() => readInputs(env)).toThrow(new RegExp(`\`${name}\``));
});

test('dry-run is true or false', () => {
  expect(readInputs({ ...required, 'INPUT_DRY-RUN': 'true' }).dryRun).toBe(true);
  expect(readInputs({ ...required, 'INPUT_DRY-RUN': 'false' }).dryRun).toBe(false);
  expect(() => readInputs({ ...required, 'INPUT_DRY-RUN': 'yes' })).toThrow(/`dry-run` must be true or false/);
});

test('a trailing slash is not part of the registry or its audience', () => {
  const inputs = readInputs({ ...required, INPUT_REGISTRY: 'https://r.example//' });
  expect(inputs.registry).toBe('https://r.example');
  expect(inputs.audience).toBe('https://r.example');
});

test.each(['http://127.0.0.1:8787', 'http://localhost:8787', 'http://[::1]:8787', 'https://r.example/base'])('%s is a registry', (registry) => {
  expect(readInputs({ ...required, INPUT_REGISTRY: registry }).registry).toBe(registry);
});

test.each(['http://r.example', 'registry.celesta.studio', 'ftp://r.example', 'https://user:pw@r.example', 'https://r.example/?x=1'])(
  '%s is not a registry',
  (registry) => {
    expect(() => readInputs({ ...required, INPUT_REGISTRY: registry })).toThrow(PublishFailure);
    expect(() => readInputs({ ...required, INPUT_REGISTRY: registry })).toThrow(/`registry`/);
  },
);
