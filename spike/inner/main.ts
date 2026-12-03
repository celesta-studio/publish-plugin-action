import type { Buffer } from 'node:buffer';

const MARKER: string = 'main';
const bytes: Buffer | undefined = undefined;

console.log(`node ${process.version}`);
console.log(`MARKER ${MARKER}`);
console.log(`execArgv ${JSON.stringify(process.execArgv)} ${typeof bytes}`);
