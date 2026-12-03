import { inflateRawSync } from 'node:zlib';

import { PublishFailure, messageOf } from './errors.ts';

const END_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_SIZE = 22;
const CENTRAL_SIZE = 46;
const LOCAL_SIZE = 30;
// The end record is followed only by the archive's comment, of at most 65535 bytes.
const MAX_COMMENT = 0xffff;

/**
 * The bytes of the entry called exactly `name` in a ZIP archive, or undefined
 * when it has none. Reads stored and deflated entries; ZIP64 archives,
 * encrypted entries and other compression methods are refused.
 */
export function readZipEntry(zip: Uint8Array, name: string): Uint8Array | undefined {
  const bytes = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = endRecord(bytes);
  const count = bytes.readUInt16LE(end + 10);
  const size = bytes.readUInt32LE(end + 12);
  let at = bytes.readUInt32LE(end + 16);
  if (count === 0xffff || size === 0xffffffff || at === 0xffffffff) {
    throw new PublishFailure('ZIP64 archives are not supported');
  }
  if (at + size > end) throw new PublishFailure("not a ZIP archive: its directory runs past the file's end");

  for (let index = 0; index < count; index += 1) {
    if (at + CENTRAL_SIZE > end || bytes.readUInt32LE(at) !== CENTRAL_SIGNATURE) {
      throw new PublishFailure('not a ZIP archive: its directory is damaged');
    }
    const nameLength = bytes.readUInt16LE(at + 28);
    const next = at + CENTRAL_SIZE + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    if (next > end) throw new PublishFailure('not a ZIP archive: its directory is damaged');
    if (bytes.toString('utf8', at + CENTRAL_SIZE, at + CENTRAL_SIZE + nameLength) === name) {
      return entryData(bytes, at, name);
    }
    at = next;
  }
  return undefined;
}

/** Where the end-of-central-directory record starts. */
function endRecord(bytes: Buffer): number {
  const lowest = Math.max(0, bytes.length - END_SIZE - MAX_COMMENT);
  for (let at = bytes.length - END_SIZE; at >= lowest; at -= 1) {
    if (bytes.readUInt32LE(at) === END_SIGNATURE && at + END_SIZE + bytes.readUInt16LE(at + 20) === bytes.length) {
      return at;
    }
  }
  throw new PublishFailure('not a ZIP archive');
}

/**
 * The data of the entry whose central directory record is at `central`. Its
 * sizes and method come from that record: an entry written with a data
 * descriptor has none in its local header.
 */
function entryData(bytes: Buffer, central: number, name: string): Uint8Array {
  if (bytes.readUInt16LE(central + 8) & 1) throw new PublishFailure(`${name} is encrypted`);
  const method = bytes.readUInt16LE(central + 10);
  const compressedSize = bytes.readUInt32LE(central + 20);
  const size = bytes.readUInt32LE(central + 24);
  const local = bytes.readUInt32LE(central + 42);
  if (compressedSize === 0xffffffff || size === 0xffffffff || local === 0xffffffff) {
    throw new PublishFailure('ZIP64 archives are not supported');
  }
  if (local + LOCAL_SIZE > bytes.length || bytes.readUInt32LE(local) !== LOCAL_SIGNATURE) {
    throw new PublishFailure(`not a ZIP archive: ${name} has no local header`);
  }
  const start = local + LOCAL_SIZE + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
  if (start + compressedSize > bytes.length) {
    throw new PublishFailure(`not a ZIP archive: ${name} runs past the file's end`);
  }
  const data = bytes.subarray(start, start + compressedSize);
  if (method === 0) return data;
  if (method !== 8) throw new PublishFailure(`${name} uses compression method ${method}; only stored and deflated entries are read`);
  try {
    return inflateRawSync(data, { maxOutputLength: size });
  } catch (error) {
    throw new PublishFailure(`${name} could not be inflated: ${messageOf(error)}`);
  }
}
