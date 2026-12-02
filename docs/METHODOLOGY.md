# V0.1 Simulation Methodology

## Time and event ordering

Time is an integer simulation tick. A tick is an abstract scheduler iteration and has no conversion to milliseconds. The deterministic loop orders work as follows:

1. Make every request with `arrivalTime <= t` visible in the FCFS waiting queue.
2. Reject requests whose full prompt-plus-output reservation exceeds total capacity.
3. Admit requests under the active-slot and reserved-capacity limits.
4. Spend at most `tokenBudgetPerTick` units of work in stable FCFS request order. Prefill consumes prompt tokens; decode emits one output token per unit.
5. Record completion at the end boundary `t + 1`; release the slot and reservation there.
6. Advance to the next tick. If the system is idle, jump to the next arrival without creating empty events.

A prompt completed during a tick can decode starting in the next tick. Arrivals during active work become eligible at the next scheduling boundary. Request IDs break ties for simultaneous arrivals.

## Policy definitions

**Static batches** admit a cohort (up to the active-request limit) only when no request from the previous cohort remains active. The next cohort uses FCFS ordering.

**Continuous batches** can fill free slots at every tick boundary. Running requests keep their slots until completion; V0.1 does not preempt a request or transfer partial request work between slots. An FCFS request blocked by current KV reservations remains waiting until enough capacity is released.

These definitions are intentionally simpler than vLLM and SGLang schedulers. In particular, V0.1 does not model model-forward latency, chunked prefill, engine queue priorities, physical KV blocks, asynchronous execution, or preemption.

## Workload generation

The browser workload generator uses xorshift32 with an unsigned 32-bit seed. Prompt and output lengths are sampled uniformly from inclusive integer bounds. Inter-arrival spacing is sampled as a rounded value in `[0.5 × mean, 1.5 × mean]`, with a minimum spacing of one tick when the mean is positive; a mean of zero creates a burst at one timestamp. The resulting explicit request list is the input to both policy runs.

## Token budget and KV capacity

The token budget counts prompt tokens processed plus output tokens emitted during a tick. Work is allocated in stable FCFS order. Therefore a large prompt can consume the whole budget before later active requests receive work in that tick; this intentionally simple policy is visible and testable.

On admission, a request reserves `promptTokens + outputTokens` capacity for its entire active lifetime. A request with a reservation larger than total capacity is rejected at arrival. Reservations are released at completion. This is a conservative admission oracle because final output length is known in advance; it avoids mid-decode allocation failure but may reduce concurrency compared with incremental physical block allocation.

## Metric definitions

- **TTFT:** `firstTokenAt - arrivalTime`; includes queue and prompt processing.
- **TPOT:** `(lastTokenAt - firstTokenAt) / (emittedTokens - 1)` for requests with at least two output tokens. Otherwise undefined.
- **End-to-end latency:** `completedAt - arrivalTime`.
- **Output rate:** total emitted output tokens divided by the final completion tick (run makespan). This is a run-level average, not a steady-state rate.
- **Slot utilization:** sum of occupied request-slot ticks divided by `maxActiveRequests * makespan`. It is not device utilization or useful-token efficiency.
- Rejected and incomplete requests do not contribute to completed-request latency means.

## Known trade-offs and next work

The shared budget is assigned in stable request order rather than with a separate prefill/decode priority policy. The reservation model knows the target output length and is not a physical cache simulation. V0.2 will introduce fixed-size blocks, per-request block tables, and allocation/release events; policy comparisons must continue to share identical workloads and limits.
