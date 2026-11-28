import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { z } from 'zod';
import { createPaidMarketBrief, marketBrief } from '../src/index.js';
import { createPaymentJournal } from '../src/journal.js';
import { assertFunded, evmAddress, verifyMarketBriefPayment } from '../src/verify.js';
import { runMarketWindow } from '../examples/run-tool.js';

const root = new URL('./', import.meta.url);
const journal = createPaymentJournal(new URL('../.payments/', root));
const signatureInput = z.object({ signature: z.string().regex(/^0x[0-9a-f]{130}$/i) }).strict();
const payerInput = z.object({ payer: evmAddress }).strict();
const headers = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};

const responseJson = (value) => JSON.stringify(value, (_, item) =>
  typeof item === 'bigint' ? item.toString() : item);

function reply(response, status, value, contentType = 'application/json; charset=utf-8') {
  response.writeHead(status, { ...headers, 'Content-Type': contentType });
  response.end(typeof value === 'string' ? value : responseJson(value));
}

async function parseBody(request) {
  if (request.headers['content-type'] !== 'application/json') throw new Error('Expected JSON.');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 2048) throw new Error('Request body exceeded 2 KiB.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function start() {
  if (await journal.getAttempt()) throw new Error('This checkout already has a payment attempt. Use npm run verify.');
  const expected = process.env.BIQ_X402_EXPECTED_PAYER
    ? evmAddress.parse(process.env.BIQ_X402_EXPECTED_PAYER)
    : null;
  const routes = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/wallet.js', ['wallet.js', 'text/javascript; charset=utf-8']],
    ['/wallet.css', ['wallet.css', 'text/css; charset=utf-8']],
  ]);
  let origin;
  let flow;
  let submitted = false;
  const lifetime = AbortSignal.timeout(8 * 60_000);

  async function prepare(request) {
    const { payer } = payerInput.parse(await parseBody(request));
    if (expected && payer !== expected) throw new Error('The selected account differs from the configured payer.');
    if (flow) throw new Error('This wallet session has already prepared a request.');

    const offer = Promise.withResolvers();
    const approval = Promise.withResolvers();
    approval.promise.catch(() => {});
    const signer = {
      address: payer,
      signTypedData(typedData) {
        offer.resolve(typedData);
        return approval.promise;
      },
    };
    flow = { approval };
    const complete = (async () => {
      await assertFunded(payer);
      const report = await runMarketWindow({
        readBrief: createPaidMarketBrief({ signer, journal }),
        signal: lifetime,
      });
      const receipt = await journal.getReceipt();
      const { nonce } = await journal.getAttempt();
      const settlement = await verifyMarketBriefPayment({ ...receipt, nonce });
      console.log(responseJson({ mode: 'live', settlement, report }));
      return settlement;
    })();
    // Capture early failures for the prepare request and later failures for submit.
    complete.catch(offer.reject);
    flow.complete = complete;
    return offer.promise;
  }

  async function handle(request, response) {
    if (`http://${request.headers.host}` !== origin) return reply(response, 403, { error: 'Invalid host.' });
    const asset = routes.get(request.url);
    if (request.method === 'GET' && asset) {
      const [file, contentType] = asset;
      const text = await readFile(new URL(file, root), 'utf8');
      const body = request.url === '/'
        ? text.replaceAll('{{price}}', marketBrief.price).replace('{{recipient}}', marketBrief.payTo)
        : text;
      return reply(response, 200, body, contentType);
    }
    if (request.method !== 'POST') return reply(response, 404, { error: 'Route not found.' });
    if (request.headers.origin !== origin) return reply(response, 403, { error: 'Invalid origin.' });

    try {
      if (request.url === '/prepare') {
        return reply(response, 200, await prepare(request));
      }
      if (request.url === '/submit') {
        const { signature } = signatureInput.parse(await parseBody(request));
        if (!flow || submitted) throw new Error('There is no pending signature to submit.');
        submitted = true;
        flow.approval.resolve(signature);
        const settlement = await flow.complete;
        return reply(response, 200, { settlement });
      }
      return reply(response, 404, { error: 'Route not found.' });
    } catch (error) {
      return reply(response, 400, { error: error instanceof z.ZodError ? 'Invalid wallet input.' : error.message });
    }
  }

  const server = createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, (request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent && !response.destroyed) {
        reply(response, 500, { error: 'Local wallet request failed.' });
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  lifetime.addEventListener('abort', () => {
    flow?.approval.reject(new Error('The local wallet session expired.'));
    server.close();
  }, { once: true });
  console.log(`Open ${origin}/ in the browser that has your Base wallet. This page is local and closes after eight minutes.`);
}

start().catch((error) => {
  console.error(error instanceof z.ZodError ? 'Invalid expected payer address.' : error.message);
  process.exitCode = 1;
});
