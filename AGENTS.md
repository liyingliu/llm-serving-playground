# Project instructions

## Product boundary
- This is a browser-only, GPU-free simulator. Never present simulated values as hardware measurements or benchmark claims.
- All visible metrics must be computed from simulation events or clearly labeled estimates.
- Keep the simulation core independent of React, browser timers, and rendering state.
- Use deterministic inputs, stable tie-breaking, and serializable configuration so runs can be reproduced.
- Public code, documentation, and UI copy must be written in English. Explain technical decisions to the project owner in Chinese.

## Engineering rules
- Keep policies and workload generation separate from the core event loop.
- Document scheduling order, time units, resource constraints, and metric definitions alongside behavior.
- Reject invalid configuration explicitly; never silently ignore a configured limit.
- Add exact small-trace tests for scheduling and metrics when changing core semantics.
- Keep dependencies small and avoid GPU, model-weight, paid API, or cloud requirements.
- Do not commit, push, or deploy without the owner's approval.

## Project workflow
- Update `docs/PROGRESS.md` when a milestone, decision, or limitation changes.
- Mark planned work as planned; do not describe unimplemented features as complete.
- Run the relevant tests and production build before reporting a code milestone.
