import { KvBlockAllocator } from '../cache/blockAllocator';
import { validateInputs } from './validate';
import type { CacheMode, RequestResult, RequestSpec, SimulationConfig, SimulationEvent, SimulationResult } from './types';

/** Run a deterministic, integer-tick scheduling simulation without browser dependencies. */
export function simulate(input: RequestSpec[], config: SimulationConfig): SimulationResult {
  validateInputs(input, config);
  const mode: CacheMode = config.cacheMode ?? 'reservation';
  const blockSize = config.kvBlockSize ?? 1;
  const specs = [...input].sort((a, b) => a.arrivalTime - b.arrivalTime || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const requests = new Map<string, RequestResult>(specs.map((request) => [request.id, {
    request, state: 'waiting', emittedTokens: 0, promptProcessed: 0,
    reservedKvTokens: request.promptTokens + request.outputTokens,
  }]));
  const events: SimulationEvent[] = [];
  const emit = (at: number, type: SimulationEvent['type'], id: string, details?: SimulationEvent['details']) => {
    events.push({ sequence: events.length, time: at, type, requestId: id, ...(details ? { details } : {}) });
  };
  const allocator = mode === 'reservation' ? undefined : new KvBlockAllocator(config.kvCapacityTokens, blockSize, emit);
  const active: RequestResult[] = [];
  const pendingBlockReleases: RequestResult[] = [];
  const arrivedIds = new Set<string>();
  let next = 0;
  let time = 0;
  let roundRobinOffset = 0;
  let reservedTokens = 0;
  const terminal = () => [...requests.values()].every((r) => r.state === 'completed' || r.state === 'rejected');
  const finish = (request: RequestResult, at: number, rejected?: string) => {
    if (rejected) {
      request.state = 'rejected';
      request.rejectedAt = at;
      request.rejectionReason = rejected;
      emit(at, 'rejected', request.request.id, { reason: rejected });
    } else {
      request.state = 'completed';
      request.completedAt = at;
      emit(at, 'completed', request.request.id);
    }
    if (allocator) {
      request.blockTable = [...allocator.getTable(request.request.id)];
      pendingBlockReleases.push(request);
    } else if (request.admittedAt !== undefined) reservedTokens -= request.reservedKvTokens;
    const index = active.indexOf(request);
    if (index >= 0) active.splice(index, 1);
  };

  while (!terminal()) {
    if (time >= (config.maxTicks ?? 100_000)) throw new Error(`Simulation exceeded maxTicks (${config.maxTicks ?? 100_000}).`);
    while (next < specs.length && specs[next].arrivalTime <= time) {
      const request = requests.get(specs[next].id)!;
      arrivedIds.add(request.request.id);
      emit(time, 'arrived', request.request.id);
      const required = mode === 'reservation' ? request.reservedKvTokens : Math.ceil(request.reservedKvTokens / blockSize);
      const capacity = mode === 'reservation' ? config.kvCapacityTokens : allocator!.totalBlocks;
      if (required > capacity) {
        const reason = mode === 'reservation' ? 'Request reservation exceeds total KV capacity.' : 'Maximum sequence length exceeds total KV block capacity.';
        request.state = 'rejected'; request.rejectedAt = time; request.rejectionReason = reason;
        emit(time, 'rejected', request.request.id, { reason });
      }
      next += 1;
    }

    const waiting = specs.map((spec) => requests.get(spec.id)!).filter((r) => r.state === 'waiting' && arrivedIds.has(r.request.id));
    const mayAdmit = config.policy === 'continuous' || active.length === 0;
    if (mayAdmit) for (const request of waiting) {
      if (active.length >= config.maxActiveRequests) {
        emit(time, 'deferred', request.request.id, { reason: 'active_request_limit' });
        if (config.policy === 'static') break;
        continue;
      }
      let admitted = false;
      if (mode === 'reservation') {
        if (reservedTokens + request.reservedKvTokens <= config.kvCapacityTokens) {
          reservedTokens += request.reservedKvTokens;
          admitted = true;
        }
      } else {
        const initialBlocks = mode === 'contiguous' ? Math.ceil(request.reservedKvTokens / blockSize) : 1;
        admitted = allocator!.allocateRequest(request.request.id, mode, initialBlocks, time);
      }
      if (!admitted) {
        emit(time, 'deferred', request.request.id, { reason: mode === 'contiguous' ? 'contiguous_fragmentation_or_capacity' : mode === 'paged' ? 'kv_blocks' : 'kv_capacity' });
        if (config.policy === 'static') break;
        continue;
      }
      request.state = request.request.promptTokens > 0 ? 'prefill' : 'decode';
      request.admittedAt = time;
      active.push(request);
      emit(time, 'admitted', request.request.id, mode === 'reservation' ? { reservedKvTokens: request.reservedKvTokens } : { blockCount: allocator!.getTable(request.request.id).length });
      if (config.policy === 'static' && active.length >= config.maxActiveRequests) break;
    }

    if (active.length === 0) {
      if (next >= specs.length) break;
      time = Math.max(time + 1, specs[next].arrivalTime);
      continue;
    }

    let budget = config.tokenBudgetPerTick;
    const serviceOrder = [...active];
    if (config.tokenOrder === 'round_robin' && serviceOrder.length > 1) {
      const offset = roundRobinOffset % serviceOrder.length;
      serviceOrder.push(...serviceOrder.splice(0, offset));
    }
    for (const request of serviceOrder) {
      if (budget <= 0) break;
      const id = request.request.id;
      if (request.state === 'prefill') {
        let work = Math.min(budget, request.request.promptTokens - request.promptProcessed, config.prefillChunkSize ?? Number.MAX_SAFE_INTEGER);
        if (allocator) {
          const room = allocator.availableTokenCapacity(id, request.promptProcessed + request.emittedTokens, mode);
          work = Math.min(work, room);
          if (work > 0 && !allocator.ensureCapacity(id, request.promptProcessed + request.emittedTokens + work, mode, time)) work = 0;
        }
        request.promptProcessed += work;
        budget -= work;
        if (allocator && work > 0) allocator.setTokenCount(id, request.promptProcessed + request.emittedTokens, time + 1);
        if (work > 0) emit(time + 1, 'prefill_progress', id, { processed: request.promptProcessed, total: request.request.promptTokens, chunkTokens: work });
        if (request.promptProcessed < request.request.promptTokens && allocator && budget >= 0 && allocator.availableTokenCapacity(id, request.promptProcessed, mode) === 0) {
          emit(time + 1, 'cache_oom', id, { processed: request.promptProcessed, total: request.request.promptTokens });
          finish(request, time + 1, 'KV block pool exhausted during prefill.');
          continue;
        }
        if (request.promptProcessed === request.request.promptTokens) {
          if (request.request.outputTokens === 0) finish(request, time + 1);
          else request.state = 'decode';
        }
        continue;
      }
      if (request.state !== 'decode') continue;
      if (allocator && !allocator.ensureCapacity(id, request.promptProcessed + request.emittedTokens + 1, mode, time)) {
        emit(time + 1, 'cache_oom', id, { emittedTokens: request.emittedTokens });
        finish(request, time + 1, 'KV block pool exhausted before the next decode token.');
        continue;
      }
      request.emittedTokens += 1;
      budget -= 1;
      if (allocator) allocator.setTokenCount(id, request.promptProcessed + request.emittedTokens, time + 1);
      emit(time + 1, 'token_emitted', id, { tokenIndex: request.emittedTokens });
      if (request.firstTokenAt === undefined) request.firstTokenAt = time + 1;
      if (request.emittedTokens === request.request.outputTokens) finish(request, time + 1);
    }
    for (const request of pendingBlockReleases.splice(0)) allocator!.releaseRequest(request.request.id, time + 1);
    if (config.tokenOrder === 'round_robin' && active.length > 0) roundRobinOffset = (roundRobinOffset + 1) % active.length;
    time += 1;
  }

  const results = [...requests.values()];
  const terminalTimes = results.flatMap((r) => r.completedAt === undefined ? (r.rejectedAt === undefined ? [] : [r.rejectedAt]) : [r.completedAt]);
  return {
    config: { ...config }, requests: results, events,
    makespan: terminalTimes.length ? Math.max(...terminalTimes) : 0,
    totalPromptTokens: results.reduce((sum, r) => sum + r.promptProcessed, 0),
    totalOutputTokens: results.reduce((sum, r) => sum + r.emittedTokens, 0),
    ...(allocator ? { cache: allocator.summary(mode) } : {}),
  };
}
