import { expect, test } from 'vitest';

import { multipart, publishParts } from '../src/multipart.ts';
import type { Part } from '../src/multipart.ts';
import type { Plugin } from '../src/plugin.ts';

const bundle = Buffer.from('{"bundle":true}');
const plugin: Plugin = {
  id: 'demo',
  version: '1.2.3',
  manifest: Buffer.from('{"id":"demo","version":"1.2.3"}'),
  archives: [
    { target: 'linux-x86_64', path: '/x/demo/linux-x86_64.zip', data: Buffer.from('linux bytes') },
    { target: 'macos-aarch64', path: '/x/demo/macos-aarch64.zip', data: Buffer.from('mac bytes') },
  ],
};

test("the parts are the manifest, then each target's archive and attestation", () => {
  const parts = publishParts(plugin, bundle);
  expect(parts.map((part) => [part.name, part.filename, part.contentType])).toEqual([
    ['manifest', 'celesta-plugin.json', 'application/json'],
    ['archive:linux-x86_64', 'linux-x86_64.zip', 'application/zip'],
    ['attestation:linux-x86_64', 'linux-x86_64.sigstore.json', 'application/json'],
    ['archive:macos-aarch64', 'macos-aarch64.zip', 'application/zip'],
    ['attestation:macos-aarch64', 'macos-aarch64.sigstore.json', 'application/json'],
  ]);
  expect(parts[0]?.data).toEqual(plugin.manifest);
  expect(parts[1]?.data).toEqual(Buffer.from('linux bytes'));
  expect(parts[2]?.data).toEqual(bundle);
  expect(parts[4]?.data).toEqual(bundle);
});

const awkward: Part[] = [
  { name: 'manifest', filename: 'celesta-plugin.json', contentType: 'application/json', data: Buffer.from('{}') },
  { name: 'archive:any', filename: 'any.zip', contentType: 'application/zip', data: Buffer.from([0, 13, 10, 45, 45, 255, 13, 10]) },
  { name: 'empty', filename: 'empty.bin', contentType: 'application/octet-stream', data: new Uint8Array(0) },
];

test('the body parses back to its parts', async () => {
  const { body, contentType } = multipart(awkward);
  const form = await new Response(body, { headers: { 'content-type': contentType } }).formData();
  const entries = [...form.entries()];
  expect(entries.map(([name]) => name)).toEqual(['manifest', 'archive:any', 'empty']);
  for (const [index, [, value]] of entries.entries()) {
    if (!(value instanceof File)) throw new Error(`part ${index} is not a file`);
    const file = value;
    expect(file.name).toBe(awkward[index]?.filename);
    expect(file.type).toBe(awkward[index]?.contentType);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(Buffer.from(awkward[index]?.data ?? []));
  }
});

test('the content type names the boundary', () => {
  expect(multipart(awkward).contentType).toMatch(/^multipart\/form-data; boundary=celesta-[0-9a-f]{32}$/);
});

test('the boundary does not occur in any part', () => {
  const boundaries = ['celesta-' + 'a'.repeat(32), 'celesta-' + 'b'.repeat(32)];
  const taken: Part[] = [{ ...awkward[0]!, data: Buffer.from(`x${boundaries[0]}x`) }];
  const { body, contentType } = multipart(taken, () => boundaries.shift() ?? 'celesta-none');
  expect(contentType).toBe(`multipart/form-data; boundary=celesta-${'b'.repeat(32)}`);
  expect(Buffer.from(body).toString('latin1').endsWith(`--celesta-${'b'.repeat(32)}--\r\n`)).toBe(true);
});
