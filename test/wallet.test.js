import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from '@x402/core/http';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { simulatedBrief } from '../examples/simulated-brief.js';
import { createPaymentJournal } from '../src/journal.js';
import { marketBrief } from '../src/index.js';
import { startWalletServer } from '../wallet/server.js';

async function setup(t, { networkFailure = false, verificationFailure = false, fundingBlock } = {}) {
  const start = Date.parse(simulatedBrief.data.asOf) + 4_000;
  let clock = start;
  t.mock.method(Date, 'now', () => clock);
  const signer = privateKeyToAccount(generatePrivateKey());
  const transaction = '0x' + 'a'.repeat(64);
  const calls = [];
  const dir = await mkdtemp(join(tmpdir(), 'market-window-'));
  const directory = pathToFileURL(dir + sep);
  const journal = createPaymentJournal(directory);
  const sessions = [];
  t.after(async () => {
    await Promise.all(sessions.map(({ close }) => close()));
    for (const file of await readdir(dir)) {
      assert.ok(['attempt.json', 'receipt.json', 'report.json'].includes(file));
      await unlink(join(dir, file));
    }
    await rmdir(dir);
  });

  async function verifyPayment() {
    const receipt = await journal.getReceipt();
    assert.equal(receipt.transaction, transaction);
    if (verificationFailure) throw new Error('Base unavailable.');
    return { ...receipt, amount: marketBrief.price, explorer: `https://basescan.org/tx/${transaction}` };
  }

  const session = await startWalletServer({
    expectedPayer: signer.address,
    journal,
    fundingBlock: fundingBlock ?? (async () => 987n),
    verifyPayment,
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
      const attempt = await journal.getAttempt();
      assert.equal(attempt.nonce, payload.authorization.nonce);
      assert.equal(attempt.fromBlock, '987');
      if (networkFailure) throw new Error('Connection closed after dispatch.');
      return Response.json({ ...simulatedBrief, ignored: 'unused response field' }, {
        headers: {
          'Payment-Response': encodePaymentResponseHeader({
            success: true, network: marketBrief.network, payer: signer.address, transaction,
          }),
        },
      });
    },
  });
  sessions.push(session);
  function postTo(url) {
    const origin = new URL(url).origin;
    return (path, body = {}, from = origin) => fetch(new URL(path, origin), {
      method: 'POST',
      headers: { Origin: from, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
  const post = postTo(session.url);
  async function restart() {
    await session.close();
    const next = await startWalletServer({
      journal: createPaymentJournal(directory),
      fundingBlock: () => assert.fail('offline recovery requested funds'),
      fetchImpl: () => assert.fail('offline recovery made a request'),
      verifyPayment: () => assert.fail('offline recovery tried to verify again'),
    });
    sessions.push(next);
    return postTo(next.url);
  }
  async function prepare() {
    const response = await post('/prepare', { payer: signer.address });
    assert.equal(response.status, 200);
    const offer = await response.json();
    return {
      expires: Number(offer.message.validBefore) * 1000,
      nonce: offer.message.nonce,
      signature: await signer.signTypedData(offer),
    };
  }
  return {
    signer, transaction, calls, journal, directory, session, post, restart, prepare,
    setTime(time) { clock = time; },
  };
}

test('the wallet page previews for free and submits at most one signed request', async (t) => {
  const waitingForFunds = Promise.withResolvers();
  const fundingBlock = Promise.withResolvers();
  const { signer, transaction, calls, journal, session, post, restart, directory } = await setup(t, {
    fundingBlock(payer) {
      assert.equal(payer, signer.address);
      waitingForFunds.resolve();
      return fundingBlock.promise;
    },
  });
  const origin = new URL(session.url).origin;
  const home = await fetch(session.url);
  assert.match(home.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const html = await home.text();
  assert.match(html, /View example/);
  assert.match(html, /download="market-window\.ics" hidden>Download calendar/);
  assert.deepEqual(await (await post('/status')).json(), { state: 'empty' });
  assert.equal((await fetch(new URL('/status', origin))).status, 404);
  assert.equal((await fetch(new URL('/.payments/report.json', origin))).status, 404);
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
  assert.equal(await journal.getAttempt(), null);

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
  const offline = await restart();
  assert.equal((await offline('/status', {}, 'https://example.invalid')).status, 403);
  const recovered = await offline('/status');
  assert.equal(recovered.headers.get('cache-control'), 'no-store');
  const saved = await recovered.json();
  assert.equal(saved.state, 'saved');
  assert.deepEqual(saved.report, report);
  assert.equal(saved.calendar, calendar);
  assert.equal(saved.settlement.explorer, settlement.explorer);
  assert.equal((await offline('/prepare', { payer: signer.address })).status, 400);
  const file = await readFile(new URL('report.json', directory), 'utf8');
  assert.ok(!file.includes(signature));
  assert.ok(!file.includes('unused response field'));
});

test('a late signature leaves the checkout unused and requires a fresh signature', async (t) => {
  const { post, prepare, calls, journal, setTime } = await setup(t);
  const { expires, ...late } = await prepare();
  setTime(expires - 20_000);
  const response = await post('/submit', late);
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'SIGNATURE_EXPIRED');
  assert.deepEqual(await journal.status(), { state: 'empty' });
  assert.deepEqual(calls, ['quote']);
  const { nonce, signature } = await prepare();
  assert.notEqual(nonce, late.nonce);
  assert.equal((await post('/submit', late)).status, 400);
  assert.equal((await post('/submit', { nonce, signature })).status, 200);
  assert.deepEqual(calls, ['quote', 'quote', 'paid']);
});

test('an abandoned wallet prompt can be replaced only after its deadline', async (t) => {
  const { post, prepare, calls, setTime, signer } = await setup(t);
  const { expires, ...abandoned } = await prepare();
  assert.equal((await post('/prepare', { payer: signer.address })).status, 400);
  setTime(expires);
  const { nonce, signature } = await prepare();
  assert.notEqual(nonce, abandoned.nonce);
  assert.equal((await post('/submit', abandoned)).status, 400);
  assert.equal((await post('/submit', { nonce, signature })).status, 200);
  assert.deepEqual(calls, ['quote', 'quote', 'paid']);
});

test('an uncertain outcome stays locked across a restart', async (t) => {
  const { post, prepare, signer, calls, restart } = await setup(t, { networkFailure: true });
  const { nonce, signature } = await prepare();
  assert.equal((await post('/submit', { nonce, signature })).status, 400);
  assert.equal((await post('/prepare', { payer: signer.address })).status, 400);
  const offline = await restart();
  assert.deepEqual(await (await offline('/status')).json(), { state: 'recorded' });
  assert.equal((await offline('/prepare', { payer: signer.address })).status, 400);
  assert.deepEqual(calls, ['quote', 'paid']);
});

test('a later Base check unlocks the original snapshot without repurchasing it', async (t) => {
  const { post, prepare, calls, restart, directory, setTime } = await setup(t, { verificationFailure: true });
  const { nonce, signature } = await prepare();
  const response = await post('/submit', { nonce, signature });
  assert.match((await response.json()).error, /Base unavailable/);
  setTime(Date.parse(simulatedBrief.data.asOf) + 7 * 86_400_000);
  const offline = await restart();
  assert.deepEqual(await (await offline('/status')).json(), { state: 'pending' });
  const journal = createPaymentJournal(directory);
  const receipt = await journal.getReceipt();
  await assert.rejects(journal.confirmReport({ ...receipt, transaction: '0x' + '3'.repeat(64) }), /different payment/);
  assert.deepEqual(await journal.status(), { state: 'pending' });
  await journal.confirmReport(receipt);
  const result = await (await offline('/status')).json();
  assert.equal(result.state, 'saved');
  assert.equal(result.report.checkedAt, '2026-11-28T13:00:04.000Z');
  assert.match(result.calendar, /DTSTART:20261128T140000Z/);
  assert.deepEqual(calls, ['quote', 'paid']);
});

test('damaged or mismatched local data cannot unlock a report or authorize a new purchase', async (t) => {
  const { post, prepare, directory, journal, signer, calls } = await setup(t);
  const { nonce, signature } = await prepare();
  assert.equal((await post('/submit', { nonce, signature })).status, 200);
  const path = new URL('report.json', directory);
  const original = await readFile(path, 'utf8');
  await writeFile(path, JSON.stringify({ ...JSON.parse(original), verified: false }));
  await assert.rejects(journal.status(), /damaged/);
  const changed = JSON.parse(original);
  changed.data.report.watchlist[0].priceUsd = 1;
  await writeFile(path, JSON.stringify(changed));
  await assert.rejects(journal.status(), /damaged/);
  await writeFile(path, original);
  const wrong = { ...await journal.getReceipt(), transaction: '0x' + '4'.repeat(64) };
  await writeFile(new URL('receipt.json', directory), JSON.stringify(wrong));
  await assert.rejects(journal.status(), /does not match/);
  assert.equal((await post('/prepare', { payer: signer.address })).status, 400);
  assert.deepEqual(calls, ['quote', 'paid']);
});

for (const stage of ['saveReport', 'confirmReport']) {
  test(`a full disk during ${stage} leaves the verified report visible and payment locked`, async (t) => {
    const { journal, prepare, post, signer, calls, transaction } = await setup(t);
    t.mock.method(journal, stage, async () => {
      throw Object.assign(new Error('Disk full'), { code: 'ENOSPC' });
    });
    const { nonce, signature } = await prepare();
    const response = await post('/submit', { nonce, signature });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.saved, false);
    assert.equal(result.settlement.transaction, transaction);
    assert.equal(result.report.coverage.windows.length, 3);
    assert.equal((await post('/prepare', { payer: signer.address })).status, 400);
    assert.deepEqual(calls, ['quote', 'paid']);
  });
}

test('older checkouts keep their receipt without inventing a report', async (t) => {
  const { signer, transaction, journal, restart } = await setup(t);
  const payer = signer.address;
  const receipt = { payer, transaction, network: marketBrief.network };
  await journal.reserve({ payer, nonce: '0x' + 'b'.repeat(64), validBefore: '1795999999' });
  await journal.saveReceipt(receipt);
  await journal.confirmReport(receipt);
  assert.deepEqual(await journal.getReceipt(), receipt);
  const offline = await restart();
  assert.deepEqual(await (await offline('/status')).json(), { state: 'recorded' });
  assert.equal((await offline('/prepare', { payer })).status, 400);
});
