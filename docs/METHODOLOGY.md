# V0.3 Simulation Methodology

## Time and event ordering

Time is an integer simulation tick. A tick is an abstract scheduler iteration and has no conversion to milliseconds. The deterministic loop orders work as follows:

1. Make every request with `arrivalTime <= t` visible in the FCFS waiting queue.
2. Reject requests whose maximum sequence exceeds total token or physical-block capacity.
3. Admit requests under the active-slot and reserved-capacity limits.
4. Spend at most `tokenBudgetPerTick` units of work in the configured FCFS or rotating request order. Prefill consumes prompt tokens subject to the per-request chunk cap; decode emits one output token per unit.
5. Record completion at the end boundary `t + 1`; release the slot and memory there.
6. Advance to the next tick. If the system is idle, jump to the next arrival without creating empty events.

A prompt completed during a tick can decode starting in the next tick. Arrivals during active work become eligible at the next scheduling boundary. Request IDs break ties for simultaneous arrivals.

## Policy definitions

**Static batches** admit a cohort (up to the active-request limit) only when no request from the previous cohort remains active. The next cohort uses FCFS ordering.

**Continuous batches** can fill free slots at every tick boundary. Running requests keep their slots until completion; V0.1 does not preempt a request or transfer partial request work between slots. An FCFS request blocked by current KV reservations remains waiting until enough capacity is released.

These definitions are intentionally simpler than vLLM and SGLang schedulers. The model does not include model-forward latency, engine queue priorities, asynchronous execution, or preemption.

## V0.3 token service experiments

`prefillChunkSize`, when set, limits prompt tokens processed for one request in one tick. Any remaining tick budget can go to later requests, including decode. A prompt that finishes at the end of a tick begins decode on the next tick. With no chunk cap, prefill can consume the remaining budget as in V0.1/V0.2.

`tokenOrder: fcfs` preserves stable arrival/ID ordering. `tokenOrder: round_robin` rotates the first active request by one position at each tick boundary; it does not preempt requests or change admissions. Combining chunk caps with rotation creates a small, reproducible fairness experiment. The UI also sweeps token budgets from 1 through 8 and runs every value through the same simulation function.

## Workload generation

The browser workload generator uses xorshift32 with an unsigned 32-bit seed. Prompt and output lengths are sampled uniformly from inclusive integer bounds. Inter-arrival spacing is sampled as a rounded value in `[0.5 × mean, 1.5 × mean]`, with a minimum spacing of one tick when the mean is positive; a mean of zero creates a burst at one timestamp. The resulting explicit request list is the input to both policy runs.

## Token budget and KV capacity

The token budget counts prompt tokens processed plus output tokens emitted during a tick. Work is allocated in the configured service order. Under FCFS, a large prompt can consume the whole budget before later active requests receive work in that tick; chunk caps and round-robin order expose alternatives without changing the budget constraint.

### V0.1 reservation mode

On admission, a request reserves `promptTokens + outputTokens` token capacity for its entire active lifetime. This preserves the original V0.1 model for comparison.

### V0.2 physical block modes

The pool contains `floor(kvCapacityTokens / kvBlockSize)` physical blocks. Any remaining tokens smaller than one full block are unusable. Each request owns an ordered logical block table containing physical block IDs. Allocation, occupancy changes, cache OOM, and release are emitted as simulation events and drive the replay visualization.

**Paged mode** allocates one block on admission, then appends any free physical block when newly materialized tokens cross the current table capacity. Physical IDs need not be adjacent. Prompt tokens enter the cache as prefill work completes; generated tokens enter when emitted. If the full target sequence exceeds the pool, it is rejected at arrival. If competing allocations exhaust the pool at runtime, the request emits `cache_oom`, is rejected, and releases its blocks so other requests can proceed.

**Contiguous mode** is a baseline that reserves `ceil((promptTokens + outputTokens) / kvBlockSize)` adjacent blocks on admission. It therefore uses the known target length as an admission reservation. If the maximum sequence can fit the pool but no suitable adjacent run is currently free, the request waits; the simulator retries after active work releases memory.

Internal fragmentation is unused capacity in allocated blocks with materialized tokens, measured as the tail slack in the request's final partially occupied block. Fully empty blocks in the contiguous reservation are tracked as allocated capacity, not internal fragmentation. Prefix sharing, reference counts, preemption, host offload, per-layer layouts, and byte-accurate sizing are not modeled.

## Metric definitions

- **TTFT:** `firstTokenAt - arrivalTime`; includes queue and prompt processing.
- **TPOT:** `(lastTokenAt - firstTokenAt) / (emittedTokens - 1)` for requests with at least two output tokens. Otherwise undefined.
- **End-to-end latency:** `completedAt - arrivalTime`.
- **Output rate:** total emitted output tokens divided by the final completion tick (run makespan). This is a run-level average, not a steady-state rate.
- **Slot utilization:** sum of occupied request-slot ticks divided by `maxActiveRequests * makespan`. It is not device utilization or useful-token efficiency.
- **Peak KV block utilization:** peak allocated physical blocks divided by total pool blocks.
- **Peak KV token utilization:** peak materialized tokens divided by usable pool token capacity.
- **Peak internal fragmentation:** maximum tail slack in partially occupied allocated blocks during the trace.
- **TTFT Jain fairness:** Jain's index over `1 / (TTFT + 1)` for requests that emitted at least one token. It ranges from 0 toward 1; higher means inverse first-token delays are more balanced for this workload. It is a narrow latency-balance indicator, not a universal fairness score.
- **TTFT spread:** maximum minus minimum TTFT among requests that emitted at least one token.
- Rejected and incomplete requests do not contribute to completed-request latency means.

## Known trade-offs and next work

There is no prefill/decode priority policy, age-based starvation prevention, or continuously measured fairness objective. Round-robin only changes the starting request at each tick. The budget sweep is limited to integer values 1 through 8. Block sizes are abstract token counts and do not imply a model's real bytes per token. All latency and throughput results are in virtual ticks; this simulator does not run a model or claim hardware performance. Comparisons use identical explicit workloads and resource limits.

## Export format

The browser downloads `llm-serving-config.json` containing the full serializable config and explicit request list, or `llm-serving-trace.json` containing that input plus the simulation result, ordered events, request outcomes, makespan, and cache summary. Export is local browser file generation; no server receives the data.
