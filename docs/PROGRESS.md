# Project Progress

## Current release: V0.3 — Serving experiments

### Completed
- [x] Read the project context and inspect the local repository and Node/npm environment.
- [x] Confirm the public repository remote exists; no remote changes were made.
- [x] Review the Pipeline Bubbles README, current vLLM scheduler source, and vLLM CLI token-budget documentation.
- [x] Record initial architecture and simulation boundaries in `AGENTS.md` and this tracker.

### Completed
- [x] Deterministic simulation core and exact correctness tests.
- [x] Browser dashboard, controls, timeline, and policy comparison.
- [x] Methodology, assumptions, and reference documentation.
- [x] CI and GitHub Pages-ready build configuration.
- [x] Unit and generated-workload invariants pass; normal and Pages-path production builds pass.
- [x] Local browser smoke check of workload switching, timeline stepping, and policy comparison.
- [x] Seeded workload generator, configurable arrival spacing/seed, and editable request fields.
- [x] Browser smoke check of seeded generation and synchronized policy comparison.
- [x] Add a GitHub Pages build-and-deploy workflow locally; publishing still requires pushing this workflow and selecting GitHub Actions in repository Pages settings.
- [x] Put the live demo link and a short recruiter-oriented quick tour at the top of the README.
- [x] Add a clearly labeled, stylized SVG dashboard preview above the Live Demo link.

### Next
- [ ] Refine the timeline visualization from user review.
- [ ] Consider importing an exported configuration and extending sweeps to additional parameters.

### Decisions
- Virtual time is measured in integer simulation ticks. It is not milliseconds and is not calibrated to hardware.
- At each tick, arrivals become eligible before scheduling. Decode emits at most one output token per active request per tick; a token budget limits total work per tick.
- Static batching admits a cohort only when its previous cohort completes. Continuous batching fills available slots at each tick boundary.
- V0.1 reserves each admitted request's full prompt-plus-output token capacity for its lifetime. This conservative reservation is an admission model, not vLLM's allocator.
- All UI metrics must be derived from request events and token counters produced by the same deterministic core used by comparison runs.
- V0.2 defaults the UI to paged blocks; V0.1 token reservation remains selectable as a baseline. A block pool has `floor(capacity / blockSize)` usable blocks and materializes processed prompt and emitted output tokens.
- Paged allocation can use arbitrary free physical IDs and grows incrementally. Contiguous baseline reserves the complete known maximum sequence as adjacent blocks at admission.
- A request that cannot fit at maximum sequence length is rejected at arrival. Runtime paged exhaustion is an explicit cache OOM rejection followed by block release; no request waits forever while holding partial allocations.
- The allocator does not model prefix sharing, preemption, host offload, per-layer cache layout, bytes per token, or real hardware performance.
- V0.3 prefill chunks cap prompt tokens per request per tick. Round-robin rotates the first active request each tick and does not preempt or alter admission.
- The TTFT Jain fairness index is computed over `1 / (TTFT + 1)` among requests that emitted at least one token; it measures first-token latency balance only, not universal or long-term fairness.
- The interactive parameter sweep re-runs token budgets from 1 through 8. JSON export is generated locally in the browser and contains either reproducible inputs or the complete event trace.
- The illustrative six-request continuous-batching expectation of 12 ticks conflicts with FCFS slot scheduling: a work-conserving non-preemptive continuous batch completes at tick 13. The 12-tick figure is the aggregate-work lower bound, not an attainable result under the stated scheduling semantics. V0.1 tests the FCFS result and makes this distinction explicit.

### V0.2 completed locally
- [x] Fixed-size KV block allocator with paged incremental growth and contiguous full-sequence reservation baseline.
- [x] Per-request logical block tables, allocation/occupancy/release events, cache OOM rejection, and replayed physical pool visualization.
- [x] Cache-strategy comparison plus event-derived peak block/token utilization and internal-fragmentation metrics.
- [x] Correctness tests cover allocation, occupancy, release, runtime memory pressure, and paged versus contiguous behavior.

### V0.2 scope exclusions carried forward
- Prefix sharing, preemption, byte-accurate model KV sizing, real engine integration, GPU kernels, or hardware benchmark claims.

### V0.3 completed locally
- [x] Configurable per-request prefill chunk caps with exact `chunkTokens` events.
- [x] FCFS versus rotating round-robin token service order and TTFT Jain/spread metrics derived from request first-token timestamps.
- [x] Same-workload fairness comparison and token-budget sweep (1–8) using the deterministic simulation core.
- [x] Browser downloads for portable config/request JSON and full simulation/event-trace JSON.
- [x] Correctness tests cover chunk limits, shared tick work, rotation behavior, and fairness metric outputs.

### Not in V0.3
- Config import, multi-parameter sweep design, prefill/decode priority scheduling, preemption, prefix caching, and hardware benchmarks.

## Environment snapshot
- Node.js: v26.3.0
- npm: 11.16.0
- Initial repository: `main`, clean working tree, one initial commit.
