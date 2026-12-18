import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { z } from 'zod';
import { buyReport } from '../src/checkout.js';
import { authorizationTooLate, ExpiredAuthorizationError, marketBrief } from '../src/payment.js';
import { assertFunded, evmAddress, transactionHash } from '../src/verify.js';
import { runExample } from '../examples/run-tool.js';
import { createCoverageCalendar } from './calendar.js';

const root = new URL('./', import.meta.url);
const offerInput = z.object({ nonce: transactionHash }).strict();
const signatureInput = offerInput.extend({ signature: z.string().regex(/^0x[0-9a-f]{130}$/i) });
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

export async function startWalletServer({
  journal,
  expectedPayer,
  fetchImpl,
  fundingBlock = assertFunded,
  verifyPayment,
  onVerified = () => {},
}) {
  const expected = evmAddress.nullish().parse(expectedPayer);
  const routes = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/wallet.js', ['wallet.js', 'text/javascript; charset=utf-8']],
    ['/wallet.css', ['wallet.css', 'text/css; charset=utf-8']],
  ]);
  let origin;
  let flow;
  const lifetime = AbortSignal.timeout(8 * 60_000);

  async function prepare(request) {
    const input = payerInput.safeParse(await parseBody(request));
    if (!input.success) throw new Error('Enter a valid Base wallet address.');
    const { payer } = input.data;
    if (expected && payer !== expected) throw new Error('The selected account differs from the configured payer.');
    if ((await journal.status()).state !== 'empty') {
      throw new Error('This checkout already has a payment record. Reload to view its status.');
    }
    // A tab may have closed while its wallet prompt was still open.
    if (flow?.validBefore && !flow.submitted && authorizationTooLate(flow.validBefore)) {
      flow.approval.reject(new ExpiredAuthorizationError());
      flow = undefined;
    }
    if (flow) throw new Error('This wallet session has already prepared a request.');

    const offer = Promise.withResolvers();
    const approval = Promise.withResolvers();
    approval.promise.catch(() => {});
    const pending = { approval, submitted: false };
    flow = pending;
    const signer = {
      address: payer,
      signTypedData(typedData) {
        pending.nonce = typedData.message.nonce;
        pending.validBefore = typedData.message.validBefore;
        offer.resolve(typedData);
        return approval.promise;
      },
    };
    pending.complete = (async () => {
      const fromBlock = await fundingBlock(payer);
      const result = await buyReport({ signer, journal, fromBlock, fetchImpl, signal: lifetime, verifyPayment });
      onVerified(result);
      return result;
    })();
    pending.complete.catch((error) => {
      offer.reject(error);
      if (flow === pending && !pending.submitted) flow = undefined;
    });
    return offer.promise;
  }

  async function handle(request, response) {
    if (`http://${request.headers.host}` !== origin) return reply(response, 403, { error: 'Invalid host.' });
    if (request.method === 'GET' && request.url === '/example') {
      const report = await runExample();
      return reply(response, 200, { report, calendar: createCoverageCalendar(report) });
    }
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
      if (request.url === '/status') {
        await parseBody(request);
        const status = await journal.status();
        if (status.state === 'saved') {
          if (expected && expected !== status.settlement.payer) {
            throw new Error('The saved report belongs to a different payer.');
          }
          return reply(response, 200, { ...status, calendar: createCoverageCalendar(status.report) });
        }
        if (flow?.submitted && status.state === 'empty') return reply(response, 200, { state: 'pending' });
        return reply(response, 200, status);
      }
      if (request.url === '/prepare') {
        return reply(response, 200, await prepare(request));
      }
      if (request.url === '/cancel') {
        const input = offerInput.safeParse(await parseBody(request));
        if (!input.success) throw new Error('No valid offer to cancel.');
        if (flow?.nonce === input.data.nonce && !flow.submitted) {
          flow.approval.reject(new Error('Wallet signature cancelled.'));
          flow = undefined;
        }
        return reply(response, 200, {});
      }
      if (request.url === '/submit') {
        const input = signatureInput.safeParse(await parseBody(request));
        if (!input.success) throw new Error('The wallet returned an invalid signature.');
        if (flow?.nonce !== input.data.nonce || flow.submitted) throw new Error('There is no matching offer to sign.');
        const pending = flow;
        pending.submitted = true;
        pending.approval.resolve(input.data.signature);
        try {
          const result = await pending.complete;
          return reply(response, 200, { ...result, calendar: createCoverageCalendar(result.report) });
        } catch (error) {
          if (error instanceof ExpiredAuthorizationError && flow === pending && (await journal.status()).state === 'empty') {
            flow = undefined;
            return reply(response, 409, { code: 'SIGNATURE_EXPIRED', error: error.message });
          }
          throw error;
        }
      }
      return reply(response, 404, { error: 'Route not found.' });
    } catch (error) {
      return reply(response, 400, { error: error.message });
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
  function close() {
    flow?.approval.reject(new Error('The local wallet session ended.'));
    if (!server.listening) return Promise.resolve();
    return new Promise((resolve) => server.close(resolve));
  }
  lifetime.addEventListener('abort', () => { void close(); }, { once: true });
  return { url: `${origin}/`, close };
}
