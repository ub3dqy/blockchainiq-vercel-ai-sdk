import { createPublicClient, decodeEventLog, erc20Abi, getAddress, http, parseAbi } from 'viem';
import { base } from 'viem/chains';
import { z } from 'zod';
import { marketBrief } from './payment.js';

export const evmAddress = z.string().regex(/^0x[0-9a-f]{40}$/i).transform((value) => getAddress(value));
export const transactionHash = z.string().regex(/^0x[0-9a-f]{64}$/i).transform((value) => value.toLowerCase());
const usdcEvents = parseAbi([
  'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);

function baseClient() {
  return createPublicClient({
    chain: base,
    transport: http('https://mainnet.base.org', { retryCount: 0, timeout: 10_000 }),
  });
}

async function assertBase(client) {
  if (await client.getChainId() !== marketBrief.chainId) {
    throw new Error('The independent RPC endpoint returned an unexpected network.');
  }
}

export async function assertFunded(address, client = baseClient()) {
  await assertBase(client);
  const balance = await client.readContract({
    address: marketBrief.asset,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [evmAddress.parse(address)],
  });
  if (balance < BigInt(marketBrief.amount)) {
    throw new Error('This wallet has less than 0.01 USDC on Base.');
  }
}

export async function verifyMarketBriefPayment({ transaction, payer, nonce }, client = baseClient()) {
  const hash = transactionHash.parse(transaction);
  const from = evmAddress.parse(payer);
  const expectedNonce = transactionHash.parse(nonce);
  await assertBase(client);
  const receipt = await client.waitForTransactionReceipt({
    hash,
    confirmations: 1,
    timeout: 25_000,
    checkReplacement: false,
  });
  if (receipt.status !== 'success' || receipt.transactionHash.toLowerCase() !== hash) {
    throw new Error('Base did not return a successful receipt for the reported transaction.');
  }

  let matchingTransfers = 0;
  let matchingAuthorizations = 0;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== marketBrief.asset.toLowerCase()) continue;
    let event;
    try {
      event = decodeEventLog({ abi: usdcEvents, topics: log.topics, data: log.data });
    } catch {
      continue;
    }
    if (event.eventName === 'Transfer' && getAddress(event.args.from) === from) {
      const { to, value } = event.args;
      if (getAddress(to) !== marketBrief.payTo || value !== BigInt(marketBrief.amount)) {
        throw new Error('The receipt includes an unexpected USDC transfer from this wallet.');
      }
      matchingTransfers += 1;
    }
    if (event.eventName === 'AuthorizationUsed' && getAddress(event.args.authorizer) === from
        && event.args.nonce.toLowerCase() === expectedNonce) {
      matchingAuthorizations += 1;
    }
  }
  if (matchingTransfers !== 1 || matchingAuthorizations !== 1) {
    throw new Error('Base did not confirm exactly one transfer and the expected payment nonce.');
  }
  return {
    transaction: hash,
    network: marketBrief.network,
    payer: from,
    payTo: marketBrief.payTo,
    amount: marketBrief.price,
    explorer: `https://basescan.org/tx/${hash}`,
  };
}
