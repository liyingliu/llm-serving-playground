import type { RequestSpec } from '../core/types';

export interface WorkloadOptions {
  count: number;
  seed: number;
  meanInterarrivalTicks: number;
  minPromptTokens: number;
  maxPromptTokens: number;
  minOutputTokens: number;
  maxOutputTokens: number;
}

/** Generate reproducible integer-valued workloads with a local xorshift32 PRNG. */
export function generateWorkload(options: WorkloadOptions): RequestSpec[] {
  const { count, seed, meanInterarrivalTicks, minPromptTokens, maxPromptTokens, minOutputTokens, maxOutputTokens } = options;
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error('count must be an integer from 1 to 100.');
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff) throw new Error('seed must be an unsigned 32-bit integer.');
  if (!Number.isFinite(meanInterarrivalTicks) || meanInterarrivalTicks < 0) throw new Error('meanInterarrivalTicks must be non-negative.');
  for (const [name, min, max] of [['prompt', minPromptTokens, maxPromptTokens], ['output', minOutputTokens, maxOutputTokens]] as const) {
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max < min) throw new Error(`${name} token bounds must be non-negative integers with min <= max.`);
  }
  if (maxPromptTokens + maxOutputTokens === 0) throw new Error('Generated requests must contain at least one token.');

  let state = seed >>> 0 || 0x6d2b79f5;
  const random = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
  const integer = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  let arrivalTime = 0;
  return Array.from({ length: count }, (_, index) => {
    if (index > 0) arrivalTime += meanInterarrivalTicks === 0 ? 0 : Math.max(1, Math.round(meanInterarrivalTicks * (0.5 + random())));
    return {
      id: `GEN-${String(index + 1).padStart(3, '0')}`,
      arrivalTime,
      promptTokens: integer(minPromptTokens, maxPromptTokens),
      outputTokens: integer(minOutputTokens, maxOutputTokens),
    };
  });
}
