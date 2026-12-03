import { expect, test } from 'vitest';

import { PublishFailure } from '../src/errors.ts';
import { readZipEntry } from '../src/zip.ts';
import { fixture, makeZip, text } from './helpers.ts';

const manifest = '{"id":"fixture","version":"1.0.0"}';

test('reads a stored entry', () => {
  expect(text(readZipEntry(makeZip({ 'a.json': 'x' }), 'a.json'))).toBe('x');
});

test('reads a deflated entry', () => {
  const zip = makeZip({ 'a.json': 'x'.repeat(5000) }, { deflate: true });
  expect(text(readZipEntry(zip, 'a.json'))).toBe('x'.repeat(5000));
});

test('reads the entry of that name among several', () => {
  const zip = makeZip({ 'first.txt': '1', 'a.json': '2', 'last.txt': '3' });
  expect(text(readZipEntry(zip, 'a.json'))).toBe('2');
});

test('an absent name is undefined', () => {
  expect(readZipEntry(makeZip({ 'dir/a.json': 'x' }), 'a.json')).toBeUndefined();
});

test("reads Info-ZIP's deflated archive", () => {
  const zip = fixture('deflated.zip');
  expect(text(readZipEntry(zip, 'celesta-plugin.json'))).toBe(manifest);
  expect(text(readZipEntry(zip, 'other.txt'))).toMatch(/^another file, long enough to deflate: (abc){200}\n$/);
});

test('reads an archive with data descriptors', () => {
  expect(text(readZipEntry(fixture('descriptor.zip'), 'celesta-plugin.json'))).toBe(manifest);
});

test('bytes that are not a ZIP are refused', () => {
  expect(() => readZipEntry(Buffer.from('not a zip'), 'a')).toThrow(PublishFailure);
  expect(() => readZipEntry(new Uint8Array(0), 'a')).toThrow(/not a ZIP archive/);
});

test('a ZIP comment does not hide the end record', () => {
  const zip = Buffer.from(makeZip({ 'a.json': 'x' }));
  zip.writeUInt16LE(300, zip.length - 2);
  const commented = Buffer.concat([zip, Buffer.alloc(300, 0x50)]);
  expect(text(readZipEntry(commented, 'a.json'))).toBe('x');
});

test('another compression method is refused', () => {
  const zip = Buffer.from(makeZip({ 'a.json': 'x' }));
  const central = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  zip.writeUInt16LE(12, central + 10);
  expect(() => readZipEntry(zip, 'a.json')).toThrow(/compression method 12/);
});

test('an encrypted entry is refused', () => {
  const zip = Buffer.from(makeZip({ 'a.json': 'x' }));
  const central = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  zip.writeUInt16LE(1, central + 8);
  expect(() => readZipEntry(zip, 'a.json')).toThrow(/encrypted/);
});

test('a ZIP64 archive is refused', () => {
  const zip = Buffer.from(makeZip({ 'a.json': 'x' }));
  zip.writeUInt32LE(0xffffffff, zip.length - 6);
  expect(() => readZipEntry(zip, 'a.json')).toThrow(/ZIP64/);
});

test('a directory that runs past the file is refused', () => {
  const zip = Buffer.from(makeZip({ 'a.json': 'x' }));
  zip.writeUInt32LE(zip.length + 10, zip.length - 6);
  expect(() => readZipEntry(zip, 'a.json')).toThrow(PublishFailure);
});
