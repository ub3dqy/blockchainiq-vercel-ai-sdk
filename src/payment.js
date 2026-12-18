import { x402Client } from '@x402/core/client';
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
  readLimitedText,
} from '@x402/core/http';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import { getAddress, verifyTypedData } from 'viem';
import { z } from 'zod';

export const marketBrief = Object.freeze({
  url: 'https://www.blockchainiq.co/api/x402/v1/brief',
  network: 'eip155:8453',
  chainId: 8453,
  asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  payTo: '0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e',
  amount: '10000',
  price: '0.01 USDC',
});

const validAddress = z.string().regex(/^0x[0-9a-f]{40}$/i);
const paymentOption = z.object({
  scheme: z.literal('exact'),
  network: z.literal(marketBrief.network),
  asset: validAddress.refine((value) => value.toLowerCase() === marketBrief.asset.toLowerCase()),
  payTo: validAddress.refine((value) => value.toLowerCase() === marketBrief.payTo.toLowerCase()),
  amount: z.literal(marketBrief.amount),
  maxTimeoutSeconds: z.number().int().positive().max(300),
  extra: z.object({
    name: z.literal('USD Coin'),
    version: z.literal('2'),
    assetTransferMethod: z.literal('eip3009').optional(),
  }),
});

const challenge = z.object({
  x402Version: z.literal(2),
  resource: z.object({ url: z.literal(marketBrief.url) }),
  accepts: z.array(z.unknown()).min(1).max(16),
});

const settlement = z.object({
  success: z.literal(true),
  network: z.literal(marketBrief.network),
  transaction: z.string().regex(/^0x[0-9a-f]{64}$/i),
  payer: validAddress.optional(),
});

const signedAuthorization = z.string().regex(/^0x[0-9a-f]{130}$/i);

const settlementMarginSeconds = 20;

export function authorizationTooLate(validBefore) {
  return Number(validBefore) <= Math.floor(Date.now() / 1000) + settlementMarginSeconds;
}

export class ExpiredAuthorizationError extends Error {
  constructor() {
    super('The signature ran out of time. No paid request was sent. Sign again for a fresh quote.');
  }
}

async function discard(response) {
  await response.body?.cancel().catch(() => {});
}

function requestBrief(fetchImpl, signal, headers = {}) {
  const deadline = AbortSignal.timeout(20_000);
  return fetchImpl(marketBrief.url, {
    method: 'GET',
    headers: { Accept: 'application/json', ...headers },
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    redirect: 'error',
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
}

export async function getMarketBriefQuote({ fetchImpl = fetch, signal } = {}) {
  const response = await requestBrief(fetchImpl, signal);
  const header = response.headers.get('PAYMENT-REQUIRED');
  await discard(response);
  if (response.status !== 402 || !header || header.length > 32_768) {
    throw new Error(`Expected a bounded x402 challenge (HTTP 402), received HTTP ${response.status}.`);
  }

  let parsed;
  try {
    parsed = challenge.parse(decodePaymentRequiredHeader(header));
  } catch {
    throw new Error('Market Brief returned a malformed x402 v2 challenge.');
  }
  const matches = parsed.accepts
    .map((option) => paymentOption.safeParse(option))
    .filter((option) => option.success);
  if (matches.length !== 1) {
    throw new Error('The quote does not uniquely match 0.01 USDC on Base and the pinned recipient.');
  }

  return { x402Version: 2, resource: parsed.resource, accepts: [matches[0].data] };
}

export function createPaidMarketBrief({ signer, journal, fromBlock, fetchImpl = fetch }) {
  if (!journal?.reserve || !journal?.saveReceipt) {
    throw new Error('Paid mode requires a journal that reserves one attempt and stores its receipt.');
  }
  const payer = getAddress(validAddress.parse(signer.address));
  const checkedSigner = {
    address: payer,
    async signTypedData(typedData) {
      const signature = signedAuthorization.parse(await signer.signTypedData(typedData));
      if (!await verifyTypedData({ ...typedData, address: payer, signature })) {
        throw new Error('The payment signature does not match the selected wallet.');
      }
      return signature;
    },
  };
  const client = new x402Client().register(marketBrief.network, new ExactEvmScheme(checkedSigner));
  let attempt;

  async function pay(signal) {
    const quote = await getMarketBriefQuote({ fetchImpl, signal });
    signal?.throwIfAborted();
    const payload = await client.createPaymentPayload(quote);
    signal?.throwIfAborted();
    const { validBefore, nonce } = payload.payload.authorization;
    if (authorizationTooLate(validBefore)) {
      // Nothing was reserved or sent. Only this branch can release the shared attempt.
      attempt = undefined;
      throw new ExpiredAuthorizationError();
    }

    const headers = { 'Payment-Signature': encodePaymentSignatureHeader(payload) };
    await journal.reserve({ payer, nonce, validBefore, fromBlock: fromBlock?.toString() });
    // The reservation survives an unknown outcome. Never repeat the paid GET.
    const response = await requestBrief(fetchImpl, signal, headers);
    try {
      const receiptHeader = response.headers.get('PAYMENT-RESPONSE');
      if (!receiptHeader || receiptHeader.length > 4096) {
        throw new Error(`No usable settlement receipt (HTTP ${response.status}). Check the journal before any further action.`);
      }
      const receipt = settlement.safeParse(decodePaymentResponseHeader(receiptHeader));
      if (!receipt.success || (receipt.data.payer && getAddress(receipt.data.payer) !== payer)) {
        throw new Error('The settlement receipt did not confirm a payment by the selected wallet.');
      }
      const proof = { payer, transaction: receipt.data.transaction, network: receipt.data.network };
      await journal.saveReceipt(proof);
      if (!response.ok) {
        throw new Error(`Payment receipt saved, but the Market Brief returned HTTP ${response.status}.`);
      }
      const contentType = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
      if (contentType !== 'application/json') {
        throw new Error('Payment receipt saved, but the Market Brief did not return JSON.');
      }
      return { brief: JSON.parse(await readLimitedText(response, 256_000)), proof };
    } finally {
      await discard(response);
    }
  }

  return ({ signal } = {}) => {
    attempt ??= pay(signal);
    return attempt;
  };
}
