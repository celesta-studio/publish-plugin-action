import { expect, test } from 'vitest';

import { bundleSubjects } from '../src/bundle.ts';
import { PublishFailure } from '../src/errors.ts';
import { makeBundle } from './helpers.ts';

function bundleOf(statement: unknown): Uint8Array {
  const payload = Buffer.from(JSON.stringify(statement)).toString('base64');
  return Buffer.from(JSON.stringify({ dsseEnvelope: { payload } }));
}

test("subjects are the statement's sha256 digests", () => {
  expect(bundleSubjects(makeBundle(['aa', 'bb']))).toEqual(new Set(['aa', 'bb']));
});

test('digests compare in lowercase', () => {
  expect(bundleSubjects(makeBundle(['ABCDEF']))).toEqual(new Set(['abcdef']));
});

test('a subject without a sha256 digest is skipped', () => {
  const bundle = bundleOf({ subject: [{ name: 'a', digest: { sha512: 'x' } }, { name: 'b', digest: { sha256: 'bb' } }, { name: 'c' }] });
  expect(bundleSubjects(bundle)).toEqual(new Set(['bb']));
});

test.each([
  ['an empty object', Buffer.from('{}')],
  ['text', Buffer.from('not json')],
  ['a JSON null', Buffer.from('null')],
  ['a payload that is not JSON', Buffer.from(JSON.stringify({ dsseEnvelope: { payload: Buffer.from('nope').toString('base64') } }))],
  ['a statement without subjects', bundleOf({ predicateType: 'x' })],
  ['a statement whose subject is not a list', bundleOf({ subject: 'x' })],
])('%s is not a bundle', (_, bundle) => {
  expect(() => bundleSubjects(bundle)).toThrow(PublishFailure);
  expect(() => bundleSubjects(bundle)).toThrow(/not a Sigstore bundle of an in-toto statement/);
});
