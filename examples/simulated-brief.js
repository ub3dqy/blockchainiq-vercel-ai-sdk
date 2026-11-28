// Synthetic numbers and events for repeatable, offline demonstrations.
export const simulatedBrief = {
  source: 'Blockchain IQ',
  data: {
    asOf: '2026-11-28T13:00:00Z',
    coins: [
      { symbol: 'btc', price: 72000, change24h: -1.8, change7d: 3.2, change30d: 5.6, priceSource: 'coingecko' },
      { symbol: 'eth', price: 2230, change24h: 0.3, change7d: 0.9, change30d: -2.4, priceSource: 'coingecko' },
      { symbol: 'sol', price: 101, change24h: -0.7, change7d: -2.1, change30d: 1.3, priceSource: 'coingecko' },
      { symbol: 'xrp', price: 1.1, change24h: 0.2, change7d: 1.9, change30d: 2.5, priceSource: 'biq' },
    ],
    events: [
      { date: '2026-11-28', time: '09:30', title: 'Example macro release', category: 'Macro', importance: 3 },
      { date: '2026-11-28', time: '09:50', title: 'Example policy remarks', category: 'Macro', importance: 3 },
      { date: '2026-11-28', time: '14:30', title: 'Example policy briefing', category: 'Macro', importance: 2 },
      { date: '2026-11-29', time: '13:00', title: 'Example network vote', category: 'Crypto', importance: 3 },
      { date: '2026-11-29', time: null, title: 'Example update with time to be confirmed', category: 'Crypto', importance: 2 },
    ],
    flags: ['The macro release and policy remarks share a coverage window.'],
  },
};
