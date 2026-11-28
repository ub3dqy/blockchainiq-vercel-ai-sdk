import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { evmAddress, transactionHash } from './verify.js';
import { z } from 'zod';

const reservedPayment = z.object({
  payer: evmAddress,
  nonce: transactionHash,
  validBefore: z.string().regex(/^\d{1,12}$/),
  fromBlock: z.string().regex(/^\d{1,20}$/).optional(),
});
const storedReceipt = z.object({
  transaction: transactionHash,
  payer: evmAddress,
  network: z.literal('eip155:8453'),
});

export function createPaymentJournal(directory) {
  const pendingPath = new URL('attempt.json', directory);
  const receiptPath = new URL('receipt.json', directory);

  async function store(path, data) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(path, JSON.stringify(data, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
      flush: true,
    });
  }

  async function read(path) {
    try {
      return JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  return {
    async reserve(info) {
      try {
        await store(pendingPath, { ...reservedPayment.parse(info), attemptedAt: new Date().toISOString() });
      } catch (error) {
        if (error.code === 'EEXIST') {
          throw new Error('This checkout has already reserved a paid request. Inspect .payments before doing anything else.');
        }
        throw error;
      }
    },
    async saveReceipt(proof) {
      await store(receiptPath, storedReceipt.parse(proof));
    },
    async getAttempt() {
      const saved = await read(pendingPath);
      return saved && reservedPayment.parse(saved);
    },
    async getReceipt() {
      const saved = await read(receiptPath);
      return saved && storedReceipt.parse(saved);
    },
  };
}
