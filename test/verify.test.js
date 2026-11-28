import assert from 'node:assert/strict';
import { mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { encodeAbiParameters, encodeEventTopics, parseAbi } from 'viem';
import { marketBrief } from '../src/index.js';
import { createPaymentJournal } from '../src/journal.js';
import { assertFunded, verifyMarketBriefPayment, verifyRecordedPayment } from '../src/verify.js';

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

test('wallet balance and recovery start at the same Base block', async () => {
  const client = {
    async getChainId() { return 8453; },
    async getBlockNumber() { return 840n; },
    async readContract({ address, functionName, blockNumber }) {
      assert.equal(address, marketBrief.asset);
      assert.equal(functionName, 'balanceOf');
      assert.equal(blockNumber, 840n);
      return 10_000n;
    },
  };
  assert.equal(await assertFunded(payer, client), 840n);
  await assert.rejects(assertFunded(payer, { ...client, readContract: async () => 9_999n }), /less than 0.01/);
});

test('recovers the transaction from the saved nonce when the HTTP receipt is missing', async () => {
  const journal = {
    async getAttempt() { return { payer, nonce, fromBlock: '600' }; },
    async getReceipt() { return null; },
  };
  const pages = [];
  const client = {
    ...chain(),
    async getBlockNumber() { return 1_160n; },
    async getLogs(options) {
      assert.equal(options.address, marketBrief.asset);
      assert.equal(options.event.name, 'AuthorizationUsed');
      assert.deepEqual(options.args, { authorizer: payer, nonce });
      pages.push([options.fromBlock, options.toBlock]);
      if (options.fromBlock === 600n) return [{ removed: true, transactionHash: transaction }];
      return [{ transactionHash: transaction }];
    },
  };
  assert.equal((await verifyRecordedPayment(journal, undefined, client)).transaction, transaction);
  assert.deepEqual(pages, [[600n, 1_099n], [1_100n, 1_160n]]);
});

test('recovery stays bounded and leaves the recorded attempt in place without a transfer', async () => {
  const attempt = { payer, nonce, fromBlock: '600' };
  const journal = {
    async getAttempt() { return attempt; },
    async getReceipt() { return null; },
  };
  const pages = [];
  const client = {
    ...chain(),
    async getBlockNumber() { return 9_500n; },
    async getLogs(options) {
      pages.push(options.toBlock);
      return [];
    },
  };
  await assert.rejects(verifyRecordedPayment(journal, undefined, client), /No matching payment found/);
  assert.deepEqual(pages, [1_099n, 1_599n, 2_099n, 2_599n, 3_099n]);
  assert.deepEqual(await journal.getAttempt(), attempt);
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
