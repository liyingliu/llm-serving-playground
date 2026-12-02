import { validateInputs } from './validate';
import type { RequestResult, RequestSpec, SimulationConfig, SimulationEvent, SimulationResult } from './types';

/** Run a deterministic, integer-tick scheduling simulation without browser dependencies. */
export function simulate(input: RequestSpec[], config: SimulationConfig): SimulationResult {
  validateInputs(input, config);
  const specs = [...input].sort((a, b) => a.arrivalTime - b.arrivalTime || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const requests = new Map<string, RequestResult>(specs.map((request) => [request.id, {
    request, state: 'waiting', emittedTokens: 0, promptProcessed: 0,
    reservedKvTokens: request.promptTokens + request.outputTokens,
  }]));
  const events: SimulationEvent[] = [];
  const active: RequestResult[] = [];
  const arrivedIds = new Set<string>();
  let next = 0;
  let time = 0;
  let reservedTokens = 0;
  const emit = (at: number, type: SimulationEvent['type'], id: string, details?: SimulationEvent['details']) => {
    events.push({ sequence: events.length, time: at, type, requestId: id, ...(details ? { details } : {}) });
  };
  const terminal = () => [...requests.values()].every((r) => r.state === 'completed' || r.state === 'rejected');

  while (!terminal()) {
    if (time >= (config.maxTicks ?? 100_000)) throw new Error(`Simulation exceeded maxTicks (${config.maxTicks ?? 100_000}).`);
    while (next < specs.length && specs[next].arrivalTime <= time) {
      const request = requests.get(specs[next].id)!;
      arrivedIds.add(request.request.id);
      emit(time, 'arrived', request.request.id);
      if (request.reservedKvTokens > config.kvCapacityTokens) {
        request.state = 'rejected';
        request.rejectionReason = 'Request reservation exceeds total KV capacity.';
        emit(time, 'rejected', request.request.id, { reason: request.rejectionReason });
      }
      next += 1;
    }

    const waiting = specs.map((spec) => requests.get(spec.id)!).filter((r) => r.state === 'waiting' && arrivedIds.has(r.request.id));
    const mayAdmit = config.policy === 'continuous' || active.length === 0;
    if (mayAdmit) {
      for (const request of waiting) {
        if (active.length >= config.maxActiveRequests) {
          emit(time, 'deferred', request.request.id, { reason: 'active_request_limit' });
          if (config.policy === 'static') break;
          continue;
        }
        if (reservedTokens + request.reservedKvTokens > config.kvCapacityTokens) {
          emit(time, 'deferred', request.request.id, { reason: 'kv_capacity' });
          if (config.policy === 'static') break;
          continue;
        }
        request.state = request.request.promptTokens > 0 ? 'prefill' : 'decode';
        request.admittedAt = time;
        reservedTokens += request.reservedKvTokens;
        active.push(request);
        emit(time, 'admitted', request.request.id, { reservedKvTokens: request.reservedKvTokens });
        if (config.policy === 'static' && active.length >= config.maxActiveRequests) break;
      }
    }

    if (active.length === 0) {
      if (next >= specs.length) break;
      // Fast-forward through idle time without inventing empty ticks.
      time = Math.max(time + 1, specs[next].arrivalTime);
      continue;
    }

    let budget = config.tokenBudgetPerTick;
    const finishedThisTick: RequestResult[] = [];
    for (const request of [...active]) {
      if (budget <= 0) break;
      if (request.state === 'prefill') {
        const work = Math.min(budget, request.request.promptTokens - request.promptProcessed);
        request.promptProcessed += work;
        budget -= work;
        emit(time + 1, 'prefill_progress', request.request.id, { processed: request.promptProcessed, total: request.request.promptTokens });
        if (request.promptProcessed === request.request.promptTokens) {
          if (request.request.outputTokens === 0) {
            request.state = 'completed';
            request.completedAt = time + 1;
            emit(time + 1, 'completed', request.request.id);
            finishedThisTick.push(request);
          } else {
            request.state = 'decode';
          }
        }
        continue;
      }
      if (request.state !== 'decode') continue;
      request.emittedTokens += 1;
      budget -= 1;
      emit(time + 1, 'token_emitted', request.request.id, { tokenIndex: request.emittedTokens });
      if (request.firstTokenAt === undefined) request.firstTokenAt = time + 1;
      if (request.emittedTokens === request.request.outputTokens) {
        request.state = 'completed';
        request.completedAt = time + 1;
        emit(time + 1, 'completed', request.request.id);
        finishedThisTick.push(request);
      }
    }
    for (const request of finishedThisTick) {
      active.splice(active.indexOf(request), 1);
      reservedTokens -= request.reservedKvTokens;
    }
    time += 1;
  }

  const results = [...requests.values()];
  const completedAt = results.flatMap((r) => r.completedAt === undefined ? [] : [r.completedAt]);
  return {
    config: { ...config }, requests: results, events,
    makespan: completedAt.length ? Math.max(...completedAt) : 0,
    totalPromptTokens: results.filter((r) => r.state === 'completed').reduce((sum, r) => sum + r.promptProcessed, 0),
    totalOutputTokens: results.reduce((sum, r) => sum + r.emittedTokens, 0),
  };
}
