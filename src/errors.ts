/** What a caught value says. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
