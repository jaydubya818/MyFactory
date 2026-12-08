import { REPAIR_MAX_ROUNDS } from '../../../packages/storage/src/spend-policy.ts';
/**
 * Strict LOCAL_V4 productive-step bounds, in one place.
 *
 * Two different controls bound the repair work and they must not be confused:
 *  - LOCAL_V4_MAX_REPAIR_ROUNDS is the number of corrective ITERATIONS (one resume of the same coding session per failed check run).
 *  - REPAIR_ROUND_MAX_MODEL_CALLS (spend-policy.ts) is the number of paid MODEL CALLS a single repair round may use.
 * The Work's paid-operation plan therefore has to fund 1 + ROUNDS * CALLS productive operations at most; the hard Work ceiling and the
 * protected completion reserve still decide, at reservation time, whether any further call is admitted.
 */
export const LOCAL_V4_MAX_REPAIR_ROUNDS = REPAIR_MAX_ROUNDS;
export const LOCAL_V4_MAX_PRODUCTIVE_STEPS = 1 + LOCAL_V4_MAX_REPAIR_ROUNDS;
export type ProductiveStep = 1 | 2 | 3 | 4 | 5 | 6;
export const isProductiveStep = (value: unknown): value is ProductiveStep =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= LOCAL_V4_MAX_PRODUCTIVE_STEPS;
