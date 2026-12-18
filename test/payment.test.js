import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from '@x402/core/http';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { simulatedBrief } from '../examples/simulated-brief.js';
import { createPaidMarketBrief, getMarketBriefQuote, marketBrief, runMarketWindow } from '../src/index.js';

const hash = '0x' + '1'.repeat(64);

function challenge(changes = {}) {
  return {
    x402Version: 2,
    resource: { url: marketBrief.url },
    accepts: [
      { network: 'solana:mainnet', scheme: 'exact', amount: '10000' },
      {
        scheme: 'exact',
        network: marketBrief.network,
        asset: marketBrief.asset,
        payTo: marketBrief.payTo,
        amount: marketBrief.amount,
        maxTimeoutSeconds: 300,
        extra: { name: 'USD Coin', version: '2' },
        ...changes,
      },
    ],
  };
}

function quote(value) {
  return new Response('{}', {
    status: 402,
    headers: { 'Payment-Required': encodePaymentRequiredHeader(value) },
  });
}

for (const [title, changes] of Object.entries({
  'higher price': { amount: '10001' },
  'other chain': { network: 'eip155:1' },
  'substituted merchant': { payTo: '0x' + '2'.repeat(40) },
  'substituted token': { asset: '0x' + '3'.repeat(40) },
  'long expiration': { maxTimeoutSeconds: 301 },
  'Permit2': { extra: { name: 'USD Coin', version: '2', assetTransferMethod: 'permit2' } },
})) {
  test(`refuses a quote with ${title}`, async () => {
    const payer = privateKeyToAccount(generatePrivateKey());
    const read = createPaidMarketBrief({
      signer: { address: payer.address, signTypedData: () => assert.fail('unsafe quote reached signer') },
      journal: {
        reserve: () => assert.fail('unsafe quote reserved payment'),
        saveReceipt: () => assert.fail('no receipt expected'),
      },
      fetchImpl: async () => quote(challenge(changes)),
    });
    await assert.rejects(read(), /pinned recipient/);
  });
}

test('a different resource URL, corrupted header or duplicate option fails closed', async () => {
  const value = challenge();
  const differentResource = { ...value, resource: { url: 'https://example.invalid/api/x402/v1/brief' } };
  const duplicate = { ...value, accepts: [...value.accepts, value.accepts[1]] };
  await assert.rejects(getMarketBriefQuote({ fetchImpl: async () => quote(differentResource) }), /malformed/);
  await assert.rejects(getMarketBriefQuote({ fetchImpl: async () => quote(duplicate) }), /uniquely match/);
  await assert.rejects(getMarketBriefQuote({
    fetchImpl: async () => new Response('{}', { status: 402, headers: { 'Payment-Required': 'broken' } }),
  }), /malformed/);
});

test('a signed request goes to the pinned URL once through the SDK tool', async () => {
  const signer = privateKeyToAccount(generatePrivateKey());
  const saved = [];
  let signed = 0;
  let calls = 0;
  const reader = createPaidMarketBrief({
    signer,
    journal: {
      async reserve(attempt) { saved.push(attempt); },
      async saveReceipt(receipt) { saved.push(receipt); },
    },
    async fetchImpl(url, options) {
      assert.equal(url, marketBrief.url);
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'error');
      assert.equal(options.credentials, 'omit');
      calls += 1;
      const signature = new Headers(options.headers).get('Payment-Signature');
      if (!signature) return quote(challenge());
      signed += 1;
      const { accepted, payload, resource } = decodePaymentSignatureHeader(signature);
      assert.equal(resource.url, marketBrief.url);
      assert.equal(accepted.network, marketBrief.network);
      assert.equal(payload.authorization.value, '10000');
      assert.equal(payload.authorization.to, marketBrief.payTo);
      assert.equal(payload.authorization.from, signer.address);
      assert.equal(saved[0].nonce, payload.authorization.nonce);
      return Response.json(simulatedBrief, {
        headers: {
          'Payment-Response': encodePaymentResponseHeader({
            success: true, network: marketBrief.network, payer: signer.address, transaction: hash,
          }),
        },
      });
    },
  });

  const [report, second, data] = await Promise.all([
    runMarketWindow({ readBrief: reader, input: { symbols: ['BTC', 'ETH'] } }),
    runMarketWindow({ readBrief: reader, input: { symbols: ['SOL', 'XRP'] } }),
    reader(),
  ]);
  assert.deepEqual(report.watchlist.map(({ symbol }) => symbol), ['BTC', 'ETH']);
  assert.deepEqual(second.watchlist.map(({ symbol }) => symbol), ['SOL', 'XRP']);
  assert.equal(report.timeline.next6Hours.length, 2);
  assert.equal(data.proof.transaction, hash);
  assert.equal(signed, 1);
  assert.equal(calls, 2);
  assert.equal(saved[1].transaction, hash);
});

test('a shared reader releases an expired signature and waits for an explicit new call', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const payer = privateKeyToAccount(generatePrivateKey());
  const nonces = [];
  let reservations = 0;
  let requests = 0;
  const read = createPaidMarketBrief({
    signer: {
      address: payer.address,
      async signTypedData(data) {
        nonces.push(data.message.nonce);
        if (nonces.length === 1) now = Number(data.message.validBefore) * 1000;
        return payer.signTypedData(data);
      },
    },
    journal: {
      async reserve() { reservations += 1; },
      async saveReceipt() {},
    },
    async fetchImpl(_url, { headers }) {
      if (!new Headers(headers).has('Payment-Signature')) return quote(challenge());
      requests += 1;
      return Response.json(simulatedBrief, {
        headers: {
          'Payment-Response': encodePaymentResponseHeader({
            success: true, network: marketBrief.network, payer: payer.address, transaction: hash,
          }),
        },
      });
    },
  });
  const first = read();
  assert.equal(first, read());
  await assert.rejects(first, /No paid request was sent/);
  assert.deepEqual([reservations, requests], [0, 0]);
  const next = read();
  assert.equal(next, read());
  assert.equal((await next).proof.transaction, hash);
  assert.deepEqual([reservations, requests, nonces.length], [1, 1, 2]);
  assert.notEqual(nonces[0], nonces[1]);
});

test('an ambiguous network failure leaves one reservation and does not retry', async () => {
  const signer = privateKeyToAccount(generatePrivateKey());
  let signed = 0;
  let reserved = 0;
  const read = createPaidMarketBrief({
    signer,
    journal: {
      async reserve() { reserved += 1; },
      async saveReceipt() { assert.fail('no receipt expected'); },
    },
    async fetchImpl(_url, options) {
      if (!new Headers(options.headers).has('Payment-Signature')) return quote(challenge());
      signed += 1;
      throw new Error('Connection closed after dispatch.');
    },
  });
  await assert.rejects(read(), /Connection closed/);
  await assert.rejects(read(), /Connection closed/);
  assert.equal(signed, 1);
  assert.equal(reserved, 1);
});

test('a signature from a different wallet never reaches the paid request', async () => {
  const payer = privateKeyToAccount(generatePrivateKey());
  const other = privateKeyToAccount(generatePrivateKey());
  const read = createPaidMarketBrief({
    signer: { address: payer.address, signTypedData: other.signTypedData },
    journal: {
      async reserve() { assert.fail('wrong signer reserved payment'); },
      async saveReceipt() { assert.fail('no receipt expected'); },
    },
    async fetchImpl(_url, options) {
      assert.equal(new Headers(options.headers).has('Payment-Signature'), false);
      return quote(challenge());
    },
  });
  await assert.rejects(read(), /does not match/);
});

test('a successful receipt survives a bad paid response', async () => {
  const signer = privateKeyToAccount(generatePrivateKey());
  const receipts = [];
  const read = createPaidMarketBrief({
    signer,
    journal: {
      async reserve() {},
      async saveReceipt(receipt) { receipts.push(receipt); },
    },
    async fetchImpl(_url, options) {
      if (!new Headers(options.headers).has('Payment-Signature')) return quote(challenge());
      return new Response('Unexpected text', {
        headers: {
          'Payment-Response': encodePaymentResponseHeader({
            success: true, network: marketBrief.network, payer: signer.address, transaction: hash,
          }),
        },
      });
    },
  });
  await assert.rejects(read(), /did not return JSON/);
  await assert.rejects(read(), /did not return JSON/);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].transaction, hash);
});
