/**
 * What a caught value says, with its causes: `fetch` reports "fetch failed"
 * and keeps the reason in `cause`.
 */
export function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause === undefined ? error.message : `${error.message}: ${messageOf(error.cause)}`;
}

/** Something that stops a publish, with what the registry said, if it said anything. */
export class PublishFailure extends Error {
  readonly body: string;

  constructor(message: string, body = '') {
    super(message);
    this.name = 'PublishFailure';
    this.body = body;
  }
}
