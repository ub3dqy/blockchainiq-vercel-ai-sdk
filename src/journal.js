import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { reportSchema } from './brief.js';
import { evmAddress, paymentDetails, transactionHash } from './verify.js';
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
const snapshot = storedReceipt.extend({
  version: z.literal(1),
  nonce: transactionHash,
  report: reportSchema,
});

function reportEntry(data, verified) {
  const checksum = createHash('sha256').update(JSON.stringify({ data, verified })).digest('hex');
  return { data, verified, checksum };
}

export function createPaymentJournal(directory) {
  const pendingPath = new URL('attempt.json', directory);
  const receiptPath = new URL('receipt.json', directory);
  const reportPath = new URL('report.json', directory);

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
      const data = JSON.parse(await readFile(path, 'utf8'));
      if (!data || typeof data !== 'object') throw new Error('Invalid payment record.');
      return data;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function getAttempt() {
    const saved = await read(pendingPath);
    return saved && reservedPayment.parse(saved);
  }

  async function getReceipt() {
    const saved = await read(receiptPath);
    return saved && storedReceipt.parse(saved);
  }

  async function loadSnapshot() {
    const entry = await read(reportPath);
    if (!entry) return null;
    const saved = snapshot.safeParse(entry.data);
    if (!saved.success || typeof entry.verified !== 'boolean' ||
        reportEntry(saved.data, entry.verified).checksum !== entry.checksum) {
      throw new Error('The saved report is damaged. Keep the payment records for verification.');
    }
    const { nonce, payer, transaction } = saved.data;
    const [attempt, receipt] = await Promise.all([getAttempt(), getReceipt()]);
    if (!attempt || !receipt || attempt.nonce !== nonce || attempt.payer !== payer ||
        receipt.transaction !== transaction || receipt.payer !== payer) {
      throw new Error('The saved report does not match this payment.');
    }
    return { data: saved.data, verified: entry.verified };
  }

  return {
    getAttempt,
    getReceipt,
    async reserve(info) {
      if (await getReceipt() || await read(reportPath)) throw new Error('This checkout already has a payment record.');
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
    async saveReport(report) {
      const [attempt, receipt] = await Promise.all([getAttempt(), getReceipt()]);
      if (!attempt || receipt?.payer !== attempt.payer) throw new Error('Missing matching payment records.');
      const data = snapshot.parse({ version: 1, ...receipt, nonce: attempt.nonce, report });
      await store(reportPath, reportEntry(data, false));
    },
    async confirmReport(settlement) {
      const entry = await loadSnapshot();
      if (!entry) return; // A receipt alone can still be checked on Base.
      const { transaction, payer, network } = storedReceipt.parse(settlement);
      if (entry.data.transaction !== transaction || entry.data.payer !== payer || entry.data.network !== network) {
        throw new Error('Base verified a different payment from the one attached to this report.');
      }
      if (entry.verified) return;
      // Keep the original snapshot recoverable if the verification write is interrupted.
      const temp = new URL('report-' + randomUUID() + '.tmp', directory);
      try {
        await store(temp, reportEntry(entry.data, true));
        await rename(temp, reportPath);
      } catch (error) {
        if (error.code !== 'EEXIST') await unlink(temp).catch(() => {});
        throw error;
      }
    },
    async status() {
      const entry = await loadSnapshot();
      if (entry?.verified) {
        return { state: 'saved', report: entry.data.report, settlement: paymentDetails(entry.data) };
      }
      if (entry) return { state: 'pending' };
      if (await getAttempt() || await getReceipt()) return { state: 'recorded' };
      return { state: 'empty' };
    },
  };
}
