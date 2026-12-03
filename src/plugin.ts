import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

import { PublishFailure, messageOf } from './errors.ts';
import { readZipEntry } from './zip.ts';

export const MANIFEST = 'celesta-plugin.json';

/** One target's archive: `<target>.zip` of a plugin folder. */
export type Archive = { target: string; path: string; data: Uint8Array };

/** One version of a plugin: the manifest every archive carries, and the archives by target. */
export type Plugin = { id: string; version: string; manifest: Uint8Array; archives: Archive[] };

/**
 * The plugin in `folder`: every `*.zip` in it is one target's archive. Fails
 * unless each has the same celesta-plugin.json at its root, whose id is the
 * folder's name.
 */
export function readPlugin(folder: string): Plugin {
  // Every name ending in .zip is an archive, a link to one included: one
  // that cannot be read fails below, so no target is left out unnoticed.
  const names = readdirSync(folder)
    .filter((name) => name.endsWith('.zip'))
    .toSorted();
  if (names.length === 0) throw new PublishFailure(`${folder} has no archives`);

  const archives: Archive[] = [];
  let manifest: Buffer | undefined;
  let first = '';
  for (const name of names) {
    const path = join(folder, name);
    let data: Buffer;
    try {
      data = readFileSync(path);
    } catch (error) {
      throw new PublishFailure(`${path} cannot be read: ${messageOf(error)}`);
    }
    let inner: Uint8Array | undefined;
    try {
      inner = readZipEntry(data, MANIFEST);
    } catch (error) {
      throw new PublishFailure(`${path}: ${messageOf(error)}`);
    }
    if (inner === undefined) throw new PublishFailure(`${path} has no ${MANIFEST} at its root`);
    if (manifest === undefined) {
      manifest = Buffer.from(inner);
      first = path;
    } else if (!manifest.equals(inner)) {
      throw new PublishFailure(`${path}'s ${MANIFEST} differs from ${first}'s; every target must carry the same`);
    }
    archives.push({ target: name.slice(0, -'.zip'.length), path, data });
  }
  if (manifest === undefined) throw new PublishFailure(`${folder} has no archives`);

  const { id, version } = manifestIdentity(manifest, first);
  if (id !== basename(folder)) {
    throw new PublishFailure(`${folder}'s archives are for ${JSON.stringify(id)}, not ${JSON.stringify(basename(folder))}`);
  }
  return { id, version, manifest, archives };
}

function manifestIdentity(manifest: Buffer, path: string): { id: string; version: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifest.toString('utf8'));
  } catch (error) {
    throw new PublishFailure(`${path}'s ${MANIFEST} is not JSON: ${messageOf(error)}`);
  }
  if (typeof parsed !== 'object' || parsed === null) throw new PublishFailure(`${path}'s ${MANIFEST} is not an object`);
  const { id, version } = parsed as { id?: unknown; version?: unknown };
  if (typeof id !== 'string' || typeof version !== 'string') {
    throw new PublishFailure(`${path}'s ${MANIFEST} must give "id" and "version" as strings`);
  }
  return { id, version };
}

/**
 * Every plugin under `root` (one folder each, named after its id), in name
 * order. Fails unless `subjects`, the attestation's SHA-256 digests, name
 * every archive; all plugins are checked before any is returned.
 */
export function readPlugins(root: string, subjects: ReadonlySet<string>): Plugin[] {
  let folders: string[];
  try {
    // statSync follows links, as the attestation's glob does.
    folders = readdirSync(root)
      .filter((name) => statSync(join(root, name), { throwIfNoEntry: false })?.isDirectory() === true)
      .toSorted();
  } catch (error) {
    throw new PublishFailure(`the archives folder ${root} cannot be read: ${messageOf(error)}`);
  }
  if (folders.length === 0) throw new PublishFailure(`${root} holds no plugin folders`);

  const plugins = folders.map((folder) => readPlugin(join(root, folder)));
  for (const plugin of plugins) {
    for (const archive of plugin.archives) {
      const digest = createHash('sha256').update(archive.data).digest('hex');
      if (!subjects.has(digest)) {
        throw new PublishFailure(`the attestation bundle does not name ${archive.path} (sha256 ${digest})`);
      }
    }
  }
  return plugins;
}
