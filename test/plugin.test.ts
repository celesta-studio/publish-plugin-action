import { symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, expect, test } from 'vitest';

import { PublishFailure } from '../src/errors.ts';
import { readPlugin, readPlugins } from '../src/plugin.ts';
import { makeZip, removeTrees, sha256, text, writeTree } from './helpers.ts';

afterEach(removeTrees);

function archive(id: string, extra = ''): Uint8Array {
  return makeZip({ 'celesta-plugin.json': JSON.stringify({ id, version: '1.2.3' }), 'payload.txt': extra });
}

test('a plugin is its archives and their one manifest', () => {
  const root = writeTree({
    'demo/macos-aarch64.zip': archive('demo', 'mac'),
    'demo/linux-x86_64.zip': archive('demo', 'linux'),
    'demo/notes.txt': 'not an archive',
  });
  const plugin = readPlugin(join(root, 'demo'));
  expect(plugin.id).toBe('demo');
  expect(plugin.version).toBe('1.2.3');
  expect(text(plugin.manifest)).toBe('{"id":"demo","version":"1.2.3"}');
  expect(plugin.archives.map((a) => a.target)).toEqual(['linux-x86_64', 'macos-aarch64']);
  expect(plugin.archives[0]?.path).toBe(join(root, 'demo', 'linux-x86_64.zip'));
  expect(plugin.archives[0]?.data).toEqual(Buffer.from(archive('demo', 'linux')));
});

test('archives with different manifests are refused', () => {
  const root = writeTree({
    'demo/linux-x86_64.zip': archive('demo'),
    'demo/macos-aarch64.zip': makeZip({ 'celesta-plugin.json': '{"id":"demo","version":"1.2.4"}' }),
  });
  expect(() => readPlugin(join(root, 'demo'))).toThrow(PublishFailure);
  expect(() => readPlugin(join(root, 'demo'))).toThrow(/macos-aarch64\.zip's celesta-plugin\.json differs from .*linux-x86_64\.zip's/);
});

test('an archive without a manifest at its root is refused', () => {
  const root = writeTree({ 'demo/any.zip': makeZip({ 'demo/celesta-plugin.json': '{"id":"demo","version":"1.2.3"}' }) });
  expect(() => readPlugin(join(root, 'demo'))).toThrow(/any\.zip has no celesta-plugin\.json at its root/);
});

test('a folder must be named after its plugin', () => {
  const root = writeTree({ 'other/any.zip': archive('demo') });
  expect(() => readPlugin(join(root, 'other'))).toThrow(PublishFailure);
  expect(() => readPlugin(join(root, 'other'))).toThrow(/"demo", not "other"/);
});

test('a folder with no archives is refused', () => {
  const root = writeTree({ 'demo/readme.txt': 'x' });
  expect(() => readPlugin(join(root, 'demo'))).toThrow(/has no archives/);
});

test('a manifest that is not JSON is refused', () => {
  const root = writeTree({ 'demo/any.zip': makeZip({ 'celesta-plugin.json': 'not json' }) });
  expect(() => readPlugin(join(root, 'demo'))).toThrow(PublishFailure);
  expect(() => readPlugin(join(root, 'demo'))).toThrow(/any\.zip's celesta-plugin\.json is not JSON/);
});

test.each([
  ['a version', '{"id":"demo"}'],
  ['an id', '{"version":"1.2.3"}'],
  ['a string version', '{"id":"demo","version":1}'],
  ['an object', '[]'],
])('a manifest without %s is refused', (_, manifest) => {
  const root = writeTree({ 'demo/any.zip': makeZip({ 'celesta-plugin.json': manifest }) });
  expect(() => readPlugin(join(root, 'demo'))).toThrow(PublishFailure);
  expect(() => readPlugin(join(root, 'demo'))).toThrow(/any\.zip/);
});

test('a file that is not a ZIP is refused by its path', () => {
  const root = writeTree({ 'demo/any.zip': 'not a zip' });
  expect(() => readPlugin(join(root, 'demo'))).toThrow(/any\.zip: not a ZIP archive/);
});

function subjectsOf(...archives: Uint8Array[]): Set<string> {
  return new Set(archives.map(sha256));
}

test('plugins are read in name order, and files beside the folders are ignored', () => {
  const root = writeTree({ 'b/any.zip': archive('b'), 'a/any.zip': archive('a'), 'notes.txt': 'x' });
  const plugins = readPlugins(root, subjectsOf(archive('a'), archive('b')));
  expect(plugins.map((p) => p.id)).toEqual(['a', 'b']);
});

test('a root with no plugin folders is refused', () => {
  const root = writeTree({ 'notes.txt': 'x' });
  expect(() => readPlugins(root, new Set())).toThrow(/holds no plugin folders/);
});

test('a root that does not exist is refused', () => {
  const root = writeTree({});
  expect(() => readPlugins(join(root, 'missing'), new Set())).toThrow(PublishFailure);
});

test('an archive the bundle does not name is refused', () => {
  const root = writeTree({ 'a/any.zip': archive('a'), 'a/linux-x86_64.zip': archive('a', 'linux') });
  const check = () => readPlugins(root, subjectsOf(archive('a')));
  expect(check).toThrow(PublishFailure);
  expect(check).toThrow(new RegExp(`does not name .*linux-x86_64\\.zip \\(sha256 ${sha256(archive('a', 'linux'))}\\)`));
});

test('every plugin is checked before any is returned', () => {
  const root = writeTree({ 'a/any.zip': archive('a'), 'b/any.zip': archive('b') });
  expect(() => readPlugins(root, subjectsOf(archive('a')))).toThrow(/b.any\.zip/);
});

test('a plugin folder and an archive may be symbolic links', () => {
  const root = writeTree({ 'real/demo/linux-x86_64.zip': archive('demo'), 'real/any-file.zip': archive('demo'), 'archives/keep': '' });
  symlinkSync(join(root, 'real', 'demo'), join(root, 'archives', 'demo'), 'dir');
  symlinkSync(join(root, 'real', 'any-file.zip'), join(root, 'real', 'demo', 'any.zip'), 'file');
  const plugins = readPlugins(join(root, 'archives'), subjectsOf(archive('demo')));
  expect(plugins.map((p) => p.id)).toEqual(['demo']);
  expect(plugins[0]?.archives.map((a) => a.target)).toEqual(['any', 'linux-x86_64']);
});

test('a link that leads nowhere is refused, not skipped', () => {
  const root = writeTree({ 'demo/linux-x86_64.zip': archive('demo') });
  symlinkSync(join(root, 'missing.zip'), join(root, 'demo', 'any.zip'), 'file');
  expect(() => readPlugin(join(root, 'demo'))).toThrow(PublishFailure);
  expect(() => readPlugin(join(root, 'demo'))).toThrow(/any\.zip cannot be read/);
});
