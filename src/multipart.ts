import { randomBytes } from 'node:crypto';

import { MANIFEST } from './plugin.ts';
import type { Plugin } from './plugin.ts';

/** One file of a multipart/form-data body. */
export type Part = { name: string; filename: string; contentType: string; data: Uint8Array };

/** The publish request's parts: the manifest, then each target's archive and its attestation. */
export function publishParts(plugin: Plugin, bundle: Uint8Array): Part[] {
  const parts: Part[] = [{ name: 'manifest', filename: MANIFEST, contentType: 'application/json', data: plugin.manifest }];
  for (const { target, data } of plugin.archives) {
    parts.push({ name: `archive:${target}`, filename: `${target}.zip`, contentType: 'application/zip', data });
    parts.push({ name: `attestation:${target}`, filename: `${target}.sigstore.json`, contentType: 'application/json', data: bundle });
  }
  return parts;
}

/** A request body held in memory, which `fetch` sends with a Content-Length. */
export type Body = Uint8Array<ArrayBuffer>;

function randomBoundary(): string {
  return `celesta-${randomBytes(16).toString('hex')}`;
}

/**
 * `parts` as a multipart/form-data body, and its Content-Type. The body is
 * whole, so its sender can state its Content-Length, which the registry
 * requires. `newBoundary` is drawn again while a part contains its value.
 */
export function multipart(parts: Part[], newBoundary: () => string = randomBoundary): { body: Body; contentType: string } {
  let boundary = newBoundary();
  while (parts.some((part) => Buffer.from(part.data.buffer, part.data.byteOffset, part.data.byteLength).includes(boundary))) {
    boundary = newBoundary();
  }
  const chunks: Uint8Array[] = [];
  for (const part of parts) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\n` +
          `Content-Type: ${part.contentType}\r\n\r\n`,
      ),
      part.data,
      Buffer.from('\r\n'),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}
