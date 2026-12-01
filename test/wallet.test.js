import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from '@x402/core/http';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { simulatedBrief } from '../examples/simulated-brief.js';
import { marketBrief } from '../src/index.js';
import { startWalletServer } from '../wallet/server.js';

test('the wallet page previews for free and submits at most one signed request', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse(simulatedBrief.data.asOf) + 4_000);
  const signer = privateKeyToAccount(generatePrivateKey());
  const transaction = '0x' + 'a'.repeat(64);
  const calls = [];
  const waitingForFunds = Promise.withResolvers();
  const fundingBlock = Promise.withResolvers();
  let attempt;
  let receipt;
  const session = await startWalletServer({
    expectedPayer: signer.address,
    journal: {
      async getAttempt() { return attempt; },
      async reserve(data) {
        assert.equal(attempt, undefined);
        attempt = data;
      },
      async saveReceipt(data) { receipt = data; },
    },
    fundingBlock(payer) {
      assert.equal(payer, signer.address);
      waitingForFunds.resolve();
      return fundingBlock.promise;
    },
    async verifyPayment() {
      assert.equal(receipt.transaction, transaction);
      return { ...receipt, amount: marketBrief.price, explorer: `https://basescan.org/tx/${transaction}` };
    },
    async fetchImpl(url, { headers, redirect }) {
      assert.equal(url, marketBrief.url);
      assert.equal(redirect, 'error');
      const signature = new Headers(headers).get('Payment-Signature');
      if (!signature) {
        calls.push('quote');
        return new Response('{}', {
          status: 402,
          headers: {
            'Payment-Required': encodePaymentRequiredHeader({
              x402Version: 2,
              resource: { url },
              accepts: [{
                scheme: 'exact', network: marketBrief.network, asset: marketBrief.asset,
                payTo: marketBrief.payTo, amount: marketBrief.amount, maxTimeoutSeconds: 300,
                extra: { name: 'USD Coin', version: '2' },
              }],
            }),
          },
        });
      }
      calls.push('paid');
      const { payload } = decodePaymentSignatureHeader(signature);
      assert.equal(attempt.nonce, payload.authorization.nonce);
      assert.equal(attempt.fromBlock, '987');
      return Response.json(simulatedBrief, {
        headers: {
          'Payment-Response': encodePaymentResponseHeader({
            success: true, network: marketBrief.network, payer: signer.address, transaction,
          }),
        },
      });
    },
  });
  t.after(session.close);
  const origin = new URL(session.url).origin;
  function post(path, body, from = origin) {
    return fetch(new URL(path, origin), {
      method: 'POST',
      headers: { Origin: from, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  const home = await fetch(session.url);
  assert.match(home.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const html = await home.text();
  assert.match(html, /View example/);
  assert.match(html, /download="market-window\.ics" hidden>Download calendar/);
  const example = await (await fetch(new URL('/example', origin))).json();
  assert.equal(example.report.coverage.windows[0].events.length, 2);
  assert.match(example.calendar, /DTSTART:20261128T140000Z\r\nDTEND:20261128T150500Z/);
  assert.deepEqual(calls, []);
  assert.equal((await post('/prepare', { payer: signer.address }, 'https://example.invalid')).status, 403);
  assert.equal((await post('/prepare', { payer: '0x' + '5'.repeat(40) })).status, 400);

  const first = post('/prepare', { payer: signer.address });
  await waitingForFunds.promise;
  const early = await post('/submit', { nonce: '0x' + '0'.repeat(64), signature: '0x' + '0'.repeat(130) });
  assert.equal(early.status, 400);
  fundingBlock.resolve(987n);
  const firstOffer = await (await first).json();
  assert.equal((await post('/cancel', { nonce: firstOffer.message.nonce })).status, 200);
  assert.equal(attempt, undefined);

  const prepared = await post('/prepare', { payer: signer.address });
  assert.equal(prepared.status, 200);
  const typedData = await prepared.json();
  assert.notEqual(typedData.message.nonce, firstOffer.message.nonce);
  assert.equal(typedData.message.value, marketBrief.amount);
  assert.equal(typedData.message.to, marketBrief.payTo);
  const signature = await signer.signTypedData(typedData);
  assert.equal((await post('/cancel', { nonce: firstOffer.message.nonce })).status, 200);
  assert.equal((await post('/submit', { nonce: firstOffer.message.nonce, signature })).status, 400);
  const submission = { nonce: typedData.message.nonce, signature };
  const responses = await Promise.all([post('/submit', submission), post('/submit', submission)]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 400]);
  const { settlement, report, calendar } = await responses.find(({ ok }) => ok).json();
  assert.equal(settlement.transaction, transaction);
  assert.equal(report.watchlist[0].priceUsd, simulatedBrief.data.coins[0].price);
  assert.equal(calendar, example.calendar);
  assert.deepEqual(calls, ['quote', 'quote', 'paid']);
});
