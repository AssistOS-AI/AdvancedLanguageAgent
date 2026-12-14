import { usageResult } from '../../native-usage.mjs';
// V3 deployments advertise different private account APIs. Until their quota payload is verified, token
// metering must not be presented as remaining account credit or a weekly allowance.
export const kiroUsage = () => usageResult([]);
