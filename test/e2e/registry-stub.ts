// A stand-in for the registry, for the end-to-end job of the whole action:
//
//   node test/e2e/registry-stub.ts <port> <report.json>
//
// Answers POST /api/v1/publish with 201, and writes what it was sent to
// <report.json>: the Content-Length against the body's size, the token's
// audience, and the parts' names. The token itself is never written.
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

const [port, report] = process.argv.slice(2);
if (port === undefined || report === undefined) throw new Error('usage: node test/e2e/registry-stub.ts <port> <report.json>');

/** The `aud` claim of a JWT, unverified. */
function audience(authorization: string | undefined): unknown {
  const payload = /^Bearer [^.]+\.([^.]+)\.[^.]+$/.exec(authorization ?? '')?.[1];
  if (payload === undefined) return null;
  const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  return typeof claims === 'object' && claims !== null && 'aud' in claims ? claims.aud : null;
}

createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    void (async () => {
      const body = Buffer.concat(chunks);
      const contentType = request.headers['content-type'] ?? '';
      const form = await new Response(body, { headers: { 'content-type': contentType } }).formData();
      writeFileSync(
        report,
        JSON.stringify(
          {
            method: request.method,
            path: request.url,
            contentLength: request.headers['content-length'] ?? null,
            received: body.length,
            audience: audience(request.headers.authorization),
            userAgent: request.headers['user-agent'] ?? null,
            parts: [...form.keys()],
          },
          null,
          2,
        ),
      );
      response.writeHead(201, { 'content-type': 'application/json' }).end('{"published":true}');
    })();
  });
}).listen(Number(port), '127.0.0.1', () => console.log(`listening on 127.0.0.1:${port}`));
