import { createPaidMarketBrief, runMarketWindow } from './index.js';
import { verifyRecordedPayment } from './verify.js';

async function writeSnapshot(write) {
  try {
    await write();
    return true;
  } catch (error) {
    // A full or read-only disk must not hide a verified response. Keep validation errors fatal.
    if (['ENOSPC', 'EDQUOT', 'EACCES', 'EROFS', 'EPERM'].includes(error.code)) return false;
    throw error;
  }
}

export async function buyReport({ signer, journal, fromBlock, fetchImpl, signal, verifyPayment = verifyRecordedPayment }) {
  const report = await runMarketWindow({
    readBrief: createPaidMarketBrief({ signer, journal, fromBlock, fetchImpl }),
    signal,
  });
  // Base can be temporarily unavailable even after the API has answered.
  const written = await writeSnapshot(() => journal.saveReport(report));
  const settlement = await verifyPayment(journal);
  const saved = written && await writeSnapshot(() => journal.confirmReport(settlement));
  return { settlement, report, saved };
}
