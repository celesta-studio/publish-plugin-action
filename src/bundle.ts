import { PublishFailure, messageOf } from './errors.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The SHA-256 digests (lowercase hex) that a Sigstore bundle's in-toto
 * statement names as subjects. The bundle is not verified: the registry
 * does that.
 */
export function bundleSubjects(bundle: Uint8Array): Set<string> {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(bundle).toString('utf8'));
    const envelope = isRecord(parsed) ? parsed['dsseEnvelope'] : undefined;
    const payload = isRecord(envelope) ? envelope['payload'] : undefined;
    if (typeof payload !== 'string') throw new Error('it has no dsseEnvelope.payload');
    const statement: unknown = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
    const subjects = isRecord(statement) ? statement['subject'] : undefined;
    if (!Array.isArray(subjects)) throw new Error('its statement has no subject list');

    const digests = new Set<string>();
    for (const subject of subjects as unknown[]) {
      const digest = isRecord(subject) ? subject['digest'] : undefined;
      const sha256 = isRecord(digest) ? digest['sha256'] : undefined;
      if (typeof sha256 === 'string') digests.add(sha256.toLowerCase());
    }
    return digests;
  } catch (error) {
    throw new PublishFailure(`the attestation bundle is not a Sigstore bundle of an in-toto statement: ${messageOf(error)}`);
  }
}
