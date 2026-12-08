import { usageResult } from '../../native-usage.mjs';

// Native session token/cost statistics do not describe the provider's remaining allowance.
export const piUsage = () => usageResult([]);
