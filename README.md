# LLM Serving Playground

<p align="center"><a href="https://liyingliu.github.io/llm-serving-playground/"><img src="assets/dashboard-preview.svg" alt="Stylized preview of the LLM Serving Playground dashboard, showing event-derived metrics, a request timeline, and policy comparison" width="100%"></a></p>

<p align="center"><strong><a href="https://liyingliu.github.io/llm-serving-playground/">▶ Launch the interactive demo</a></strong> · <a href="#scheduling-model-and-assumptions">How it works</a> · <a href="#quick-start">Run locally</a></p>

An interactive, GPU-free simulator for LLM request scheduling. Explore how batching changes queueing, time to first token, throughput, and memory admission — with a deterministic event trace running entirely in your browser.

**Built for systems learning:** edit request arrivals and token lengths, generate reproducible workloads, step through scheduler decisions, and compare static with continuous batching on the same inputs.

> **Simulation only:** no model is executed and no hardware performance is measured. Virtual time is expressed in simulation ticks, not milliseconds.

### Try it in 30 seconds

1. Open the [live playground](https://liyingliu.github.io/llm-serving-playground/) and choose a workload preset.
2. Change the active slots, token budget, KV allocation strategy, and block size.
3. Step or play the timeline, then compare both policies below it.

The default mixed-length example completes in **17 simulated ticks** with static batches and **13 ticks** with continuous batching. These are outputs of the documented toy model, not hardware benchmark results.

## Quick start

```bash
npm install
npm run dev
```

Open the local URL printed by Vite. The app needs no model weights, GPU, backend, or API key.

```bash
npm test
npm run build
```

## What you can explore

- FCFS request arrivals and admission under a maximum active-request count.
- Static cohorts and continuous slot filling at tick boundaries.
- A shared per-tick token budget. Prompt tokens consume prefill work; decoding emits one output token at a time.
- Configurable prefill chunk limits and FCFS or round-robin token service order.
- A finite physical KV block pool with incremental paged allocation or contiguous full-sequence reservation.
- Event-derived TTFT, TPOT, end-to-end latency, output rate, slot occupancy, and TTFT fairness summaries.
- Seeded workload generation with configurable arrival spacing and direct editing of request arrival/prompt/output lengths.
- A token-budget sweep from 1–8 tokens per tick, plus direct JSON downloads of configuration and complete simulation traces.

Every run is deterministic for the same requests and configuration. The same core drives the UI, replay cursor, and side-by-side policy comparison.

The local workload generator uses a fixed xorshift32 algorithm. A run can be reproduced by keeping its seed and generation bounds; individual requests can also be edited before comparing policies.

## Architecture

```text
src/core/       deterministic simulator, validation, event-derived metrics
src/ui/         React dashboard and trace playback controls
tests/          exact scheduling, admission, and metric checks
docs/           methodology and progress tracker
```

The core has no React or browser dependency. The UI is a view over the serialized result; playback changes the inspected tick and does not change simulated time.

## Scheduling model and assumptions

At integer tick `t`, the engine processes requests with `arrivalTime <= t`, attempts FCFS admission, then spends up to the configured token budget across active requests in the selected token service order. Prefill advances prompt tokens subject to the per-request chunk cap. A request whose prompt finishes at the end of a tick begins decoding on the next tick. Each decode token consumes one unit of the same budget. Completed requests release their slot and KV blocks at the end of that tick.

Static batching admits a new cohort only when the active cohort is empty. Continuous batching may fill open slots at every tick boundary. The active limit and KV capacity are hard constraints. A request that fits alone but cannot fit alongside current allocations waits until capacity is released.

V0.2 adds fixed-size blocks. Paged mode allocates one block at admission and appends non-contiguous blocks as processed prompt and emitted output tokens need more space. The contiguous baseline reserves enough adjacent blocks for the full known sequence up front. A request whose maximum sequence cannot fit the pool is rejected at arrival; runtime paged exhaustion emits a cache OOM event, rejects the request, and releases its blocks. Unused capacity smaller than one block is unavailable. Prefix sharing, preemption, and chunked prefill are not implemented.

V0.3 adds chunked prefill and a rotating service order as controlled scheduling experiments. Round-robin changes the first active request each tick; it does not preempt or reorder admission. The dashboard compares FCFS with round-robin, sweeps token budgets from 1 to 8, and downloads either reproducible inputs or the full event trace as JSON. The TTFT Jain index uses `1 / (TTFT + 1)` per request and measures only first-token delay balance; it is not a general fairness guarantee.

## Metrics

- **TTFT:** first emitted output token time minus arrival time; includes queueing and prefill.
- **TPOT:** mean interval between first and last output token for requests with at least two emitted tokens. Singleton TPOT is undefined.
- **Output rate:** emitted output tokens divided by run makespan in ticks.
- **Slot utilization:** admitted request slot-time divided by configured slot-time. This is not GPU utilization.
- **KV block utilization:** peak allocated blocks divided by blocks in the pool.
- **KV token utilization:** peak materialized token occupancy divided by usable block capacity.
- **Internal fragmentation:** unused token slots in allocated, partially occupied blocks at peak; wholly empty blocks reserved by contiguous mode are excluded.
- **TTFT fairness:** Jain's index on inverse TTFT (`1 / (TTFT + 1)`), plus the observed TTFT spread.
- All counters are generated by the simulation; no benchmark curves or hardware timings are included.

## A note on the illustrative scheduling fixture

For output lengths `[4, 10, 6, 3, 7, 5]`, three slots, all requests arriving at tick 0, and one token per active request per tick, static cohorts complete in 17 ticks. Under FCFS, non-preemptive request-slot continuous batching completes in **13 ticks**: request 1 releases a slot at tick 4, request 3 at tick 6, and subsequent arrivals occupy those slots. The often-quoted 12 ticks is `ceil(35 / 3)`, the aggregate-work lower bound; reaching it requires a different preemptive work-sharing model. This project reports 13 for the stated continuous-batching semantics.

## References and fidelity

The dashboard is inspired by the explanatory presentation of [Pipeline Bubbles](https://github.com/ZiluTian/live-pipeline-bubbles), which is a live monitor of real inference-engine requests. This project is a simulator and does not reuse its implementation or visual identity.

The educational foundations include [Orca](https://www.usenix.org/conference/osdi22/presentation/yu) for iteration-level scheduling, [PagedAttention](https://arxiv.org/abs/2309.06180) for block-managed KV cache, and [Sarathi-Serve](https://arxiv.org/abs/2403.02310) for chunked prefill and throughput/latency trade-offs. For production-engine implementation context, see the [vLLM repository](https://github.com/vllm-project/vllm) and [SGLang repository](https://github.com/sgl-project/sglang). These systems make many additional decisions that are outside this simulator's scope.

For production scheduler behavior, see the [vLLM scheduler source](https://github.com/vllm-project/vllm/blob/main/vllm/v1/core/sched/scheduler.py) and [vLLM scheduler configuration](https://docs.vllm.ai/en/latest/cli/run-batch/). vLLM's scheduler includes token scheduling, KV block allocation, preemption, prefix caching, and other engine-specific behavior; our FCFS policies are educational abstractions, not replicas. SGLang likewise has engine-specific admission, scheduling, and KV management; no fidelity claim is made.

## Roadmap

- **V0.1:** deterministic scheduling, event replay, metrics, and policy comparison.
- **V0.2:** fixed-size KV blocks, logical-to-physical block tables, fragmentation, and documented allocation behavior. Implemented in the current local workspace.
- **V0.3:** chunked prefill, fairness experiments, parameter sweeps, and trace/config export. Implemented in the current local workspace.

See [docs/PROGRESS.md](docs/PROGRESS.md) for current status and decisions. See [docs/METHODOLOGY.md](docs/METHODOLOGY.md) for detailed event semantics.

## License

MIT. See [LICENSE](LICENSE).
