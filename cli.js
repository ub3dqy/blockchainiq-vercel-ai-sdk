import { privateKeyToAccount } from 'viem/accounts';
import { getMarketBriefQuote, marketBrief } from './src/index.js';
import { buyReport } from './src/checkout.js';
import { createPaymentJournal } from './src/journal.js';
import { assertFunded, evmAddress, verifyRecordedPayment } from './src/verify.js';
import { runExample } from './examples/run-tool.js';
import { startWalletServer } from './wallet/server.js';

const journal = createPaymentJournal(new URL('./.payments/', import.meta.url));
const [command, ...args] = process.argv.slice(2);

function print(value) {
  console.log(JSON.stringify(value, null, 2));
}

function printPurchase(result) {
  print({ mode: 'live', ...result });
  if (!result.saved) console.error('Could not save this report. Copy the output now and keep the payment records.');
}

try {
  if (command === 'demo' && args.length === 0) {
    print({ mode: 'simulation', report: await runExample() });
  } else if (command === 'quote' && args.length === 0) {
    await getMarketBriefQuote();
    print({ mode: 'unsigned quote', url: marketBrief.url, network: marketBrief.network, price: marketBrief.price, payTo: marketBrief.payTo });
  } else if (command === 'verify' && args.length <= 1) {
    const settlement = await verifyRecordedPayment(journal, args[0]);
    print({ mode: 'independent Base verification', settlement });
    await journal.confirmReport(settlement);
    console.error((await journal.status()).state === 'saved'
      ? 'Open the saved report with npm run report or npm run wallet.'
      : 'Payment verified. No report was saved for this attempt.');
  } else if (command === 'report' && args.length === 0) {
    const { state, settlement, report } = await journal.status();
    if (state === 'pending') throw new Error('The saved report is waiting for verification. Run npm run verify.');
    if (state === 'recorded') throw new Error('No report was saved for this payment attempt. Use npm run verify to check the payment.');
    if (state === 'empty') throw new Error('No saved report in this checkout.');
    print({ mode: 'saved snapshot', settlement, report });
  } else if (command === 'wallet' && args.length === 0) {
    const { url } = await startWalletServer({
      journal,
      expectedPayer: process.env.BIQ_X402_EXPECTED_PAYER,
      onVerified: printPurchase,
    });
    console.log(`Open ${url} in your browser. The page is available for eight minutes.`);
  } else if (command === 'live' && args.length === 1 && args[0] === '--confirm-0.01-usdc') {
    if ((await journal.status()).state !== 'empty') throw new Error('This checkout already has a payment record. Use npm run report or npm run verify.');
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
    const fromBlock = await assertFunded(signer.address);
    printPurchase(await buyReport({ signer, journal, fromBlock }));
  } else {
    throw new Error('Use npm run demo, npm run quote, npm run wallet, npm run report, npm run live -- --confirm-0.01-usdc, or npm run verify.');
  }
} catch (error) {
  console.error(error.message);
  if (command === 'live') {
    try {
      if (await journal.getAttempt()) console.error('Use npm run verify to check the recorded payment before proceeding.');
    } catch {
      console.error('Check the payment journal before proceeding.');
    }
  }
  process.exitCode = 1;
}
