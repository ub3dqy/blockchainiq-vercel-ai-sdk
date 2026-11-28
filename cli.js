import { privateKeyToAccount } from 'viem/accounts';
import { getMarketBriefQuote, createPaidMarketBrief, marketBrief } from './src/index.js';
import { createPaymentJournal } from './src/journal.js';
import { assertFunded, evmAddress, verifyMarketBriefPayment } from './src/verify.js';
import { simulatedBrief } from './examples/simulated-brief.js';
import { runMarketWindow } from './examples/run-tool.js';

const journal = createPaymentJournal(new URL('./.payments/', import.meta.url));
const [command, ...args] = process.argv.slice(2);

function print(value) {
  console.log(JSON.stringify(value, null, 2));
}

async function verify(transaction) {
  const attempt = await journal.getAttempt();
  const hash = transaction ?? (await journal.getReceipt())?.transaction;
  if (!attempt || !hash) throw new Error('A reserved attempt and a transaction hash are required to verify payment.');
  return verifyMarketBriefPayment({ ...attempt, transaction: hash });
}

try {
  if (command === 'demo' && args.length === 0) {
    print({
      mode: 'simulation',
      report: await runMarketWindow({
        readBrief: async () => ({ brief: simulatedBrief }),
        now: () => Date.parse(simulatedBrief.data.asOf) + 4_000,
      }),
    });
  } else if (command === 'quote' && args.length === 0) {
    await getMarketBriefQuote();
    print({ mode: 'unsigned quote', url: marketBrief.url, network: marketBrief.network, price: marketBrief.price, payTo: marketBrief.payTo });
  } else if (command === 'verify' && args.length <= 1) {
    print({ mode: 'independent Base verification', settlement: await verify(args[0]) });
  } else if (command === 'live' && args.length === 1 && args[0] === '--confirm-0.01-usdc') {
    if (await journal.getAttempt()) throw new Error('This checkout already has a payment attempt. Use npm run verify.');
    const key = process.env.BIQ_X402_PRIVATE_KEY;
    if (!key || !/^0x[0-9a-f]{64}$/i.test(key)) {
      throw new Error('Provide BIQ_X402_PRIVATE_KEY in the local environment for an isolated Base payer, or use the local wallet page.');
    }
    delete process.env.BIQ_X402_PRIVATE_KEY;
    let signer;
    try {
      signer = privateKeyToAccount(key);
    } catch {
      throw new Error('The configured Base payer is not a valid signing account.');
    }
    if (process.env.BIQ_X402_EXPECTED_PAYER && evmAddress.parse(process.env.BIQ_X402_EXPECTED_PAYER) !== signer.address) {
      throw new Error('The signing account differs from the selected payer address.');
    }
    await assertFunded(signer.address);
    const report = await runMarketWindow({ readBrief: createPaidMarketBrief({ signer, journal }) });
    print({ mode: 'live', settlement: await verify(), report });
  } else {
    throw new Error('Use npm run demo, npm run quote, npm run wallet, npm run live -- --confirm-0.01-usdc, or npm run verify.');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
