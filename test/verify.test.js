import assert from 'node:assert/strict';
import { mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { encodeAbiParameters, encodeEventTopics, parseAbi } from 'viem';
import { marketBrief } from '../src/index.js';
import { createPaymentJournal } from '../src/journal.js';
import { verifyMarketBriefPayment } from '../src/verify.js';

const payer = '0x' + 'f'.repeat(40);
const nonce = '0x' + 'b'.repeat(64);
const transaction = '0x' + 'c'.repeat(64);
const proof = { payer, nonce, transaction };
const abi = parseAbi([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
]);

function chain(extraTransfer) {
  const transfer = {
    address: marketBrief.asset,
    topics: encodeEventTopics({ abi, eventName: 'Transfer', args: { from: payer, to: marketBrief.payTo } }),
    data: encodeAbiParameters([{ type: 'uint256' }], [10_000n]),
  };
  const authorization = {
    address: marketBrief.asset,
    topics: encodeEventTopics({ abi, eventName: 'AuthorizationUsed', args: { authorizer: payer, nonce } }),
    data: '0x',
  };
  return {
    async getChainId() { return 8453; },
    async waitForTransactionReceipt() {
      const logs = [transfer, authorization];
      if (extraTransfer) logs.push(transfer);
      return { status: 'success', transactionHash: transaction, logs };
    },
  };
}

test('a Base receipt must match both the USDC transfer and the saved authorization', async () => {
  const result = await verifyMarketBriefPayment(proof, chain());
  assert.equal(result.amount, '0.01 USDC');
  assert.equal(result.transaction, transaction);
  await assert.rejects(verifyMarketBriefPayment(proof, chain(true)), /exactly one transfer/);
  await assert.rejects(verifyMarketBriefPayment({ ...proof, nonce: transaction }, chain()), /expected payment nonce/);
});

test('the payment journal blocks a second process from reserving the checkout', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'biq-x402-'));
  t.after(async () => {
    for (const file of ['attempt.json', 'receipt.json']) {
      await unlink(join(dir, file)).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
    await rmdir(dir);
  });

  const journalUrl = pathToFileURL(dir + sep);
  const left = createPaymentJournal(journalUrl);
  const right = createPaymentJournal(journalUrl);
  const attempt = { payer, nonce, validBefore: '1795999999' };
  const results = await Promise.allSettled([left.reserve(attempt), right.reserve(attempt)]);
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.match(results.find(({ status }) => status === 'rejected').reason.message, /already reserved/);
  assert.equal((await right.getAttempt()).nonce, nonce);
  await left.saveReceipt({ payer, transaction, network: marketBrief.network });
  assert.equal((await right.getReceipt()).transaction, transaction);
});
