import { randomUUID } from 'node:crypto';

// The runner reads lines of the log that start with `::` as workflow
// commands (`::add-mask::`, `::error::`, …). Text this action did not write,
// such as a registry's or a gateway's answer, must not be read that way.

/**
 * `text`, to be logged where the runner reads no commands: between
 * `::stop-commands::<token>` and `::<token>::`, with a token the text
 * cannot know.
 */
export function untrusted(text: string, token: string = randomUUID()): string {
  return `::stop-commands::${token}\n${text}\n::${token}::`;
}

/** `text` as the message of a workflow command, kept to the command's one line. */
export function commandData(text: string): string {
  return text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}

/** `text` as a property of a workflow command (`title=…`), which `:` and `,` would also end. */
export function commandProperty(text: string): string {
  return commandData(text).replaceAll(':', '%3A').replaceAll(',', '%2C');
}

/** `text` on one line, for a log line that names something this action did not write. */
export function oneLine(text: string): string {
  return text.replaceAll(/[\r\n]+/g, ' ');
}
