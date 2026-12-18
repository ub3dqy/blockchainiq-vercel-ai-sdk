import { runMarketWindow } from '../src/index.js';
import { simulatedBrief } from './simulated-brief.js';

export function runExample() {
  return runMarketWindow({
    readBrief: async () => ({ brief: simulatedBrief }),
    now: () => Date.parse(simulatedBrief.data.asOf) + 4_000,
  });
}
