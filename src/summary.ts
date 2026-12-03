/** What happened to one plugin: `body` is the registry's answer, when there is one to show. */
export type Row = { id: string; version: string; targets: string[]; result: string; body: string };

/** A table cell: one line, with no `|` that would end it. */
function cell(text: string): string {
  return text.replaceAll(/\s*\n\s*/g, ' ').replaceAll('|', '\\|');
}

/** A fence longer than any run of backticks in `text`. */
function fence(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

/** The job summary, in Markdown: a row per plugin, then the registry's answers. */
export function summary(rows: Row[]): string {
  const lines = ['## Registry publish', '', '| Plugin | Version | Targets | Result |', '| --- | --- | --- | --- |'];
  const details: string[] = [];
  for (const { id, version, targets, result, body } of rows) {
    lines.push(`| \`${id}\` | \`${version}\` | ${targets.map((target) => `\`${target}\``).join(', ')} | ${cell(result)} |`);
    const answer = body.trim();
    if (answer !== '') {
      const marks = fence(answer);
      details.push('', `<details><summary>${id}: the registry's answer</summary>`, '', `${marks}json`, answer, marks, '', '</details>');
    }
  }
  return [...lines, ...details].join('\n') + '\n';
}
