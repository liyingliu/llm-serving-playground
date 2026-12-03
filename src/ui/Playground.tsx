import { useEffect, useMemo, useState } from 'react';
import { summarize } from '../core/metrics';
import { simulate } from '../core/simulate';
import type { CacheMode, RequestSpec, SchedulingPolicy, SimulationConfig, SimulationResult, TokenOrder } from '../core/types';
import { generateWorkload } from '../workload/generate';
import type { WorkloadOptions } from '../workload/generate';

type Preset = { label: string; requests: RequestSpec[] };
const presets: Preset[] = [
  { label: 'Mixed output lengths', requests: [4, 10, 6, 3, 7, 5].map((outputTokens, i) => ({ id: `REQ-${String(i + 1).padStart(2, '0')}`, arrivalTime: 0, promptTokens: 0, outputTokens })) },
  { label: 'Staggered arrivals', requests: [
    { id: 'REQ-01', arrivalTime: 0, promptTokens: 12, outputTokens: 5 }, { id: 'REQ-02', arrivalTime: 2, promptTokens: 4, outputTokens: 8 },
    { id: 'REQ-03', arrivalTime: 3, promptTokens: 8, outputTokens: 4 }, { id: 'REQ-04', arrivalTime: 7, promptTokens: 2, outputTokens: 7 },
  ] },
  { label: 'Long prompts', requests: [
    { id: 'REQ-01', arrivalTime: 0, promptTokens: 22, outputTokens: 5 }, { id: 'REQ-02', arrivalTime: 0, promptTokens: 16, outputTokens: 8 },
    { id: 'REQ-03', arrivalTime: 1, promptTokens: 10, outputTokens: 4 }, { id: 'REQ-04', arrivalTime: 4, promptTokens: 6, outputTokens: 6 },
  ] },
  { label: 'Memory pressure', requests: [
    { id: 'REQ-01', arrivalTime: 0, promptTokens: 20, outputTokens: 12 }, { id: 'REQ-02', arrivalTime: 0, promptTokens: 16, outputTokens: 10 },
    { id: 'REQ-03', arrivalTime: 1, promptTokens: 14, outputTokens: 8 }, { id: 'REQ-04', arrivalTime: 2, promptTokens: 12, outputTokens: 8 },
  ] },
];
const initialConfig: SimulationConfig = { policy: 'continuous', maxActiveRequests: 3, tokenBudgetPerTick: 3, kvCapacityTokens: 96, cacheMode: 'paged', kvBlockSize: 8, prefillChunkSize: 4, tokenOrder: 'fcfs' };
const fmt = (value: number | null, digits = 1) => value === null ? '—' : value.toFixed(digits);

function downloadJson(filename: string, value: unknown) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = filename; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function stateAt(result: SimulationResult, request: RequestSpec, cursor: number): string {
  const events = result.events.filter((event) => event.requestId === request.id && event.time <= cursor);
  if (events.some((event) => event.type === 'rejected')) return 'Rejected';
  if (events.some((event) => event.type === 'completed')) return 'Completed';
  if (events.some((event) => event.type === 'token_emitted')) return 'Decode';
  if (events.some((event) => event.type === 'prefill_progress')) return 'Prefill';
  if (events.some((event) => event.type === 'admitted')) return 'Admitted';
  if (events.some((event) => event.type === 'arrived')) return 'Waiting';
  return 'Not arrived';
}

function Metric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return <article className="metric"><span>{label}</span><strong>{value}</strong><small>{detail}</small></article>;
}

function Comparison({ requests, config }: { requests: RequestSpec[]; config: SimulationConfig }) {
  const rows = (['static', 'continuous'] as SchedulingPolicy[]).map((policy) => {
    const result = simulate(requests, { ...config, policy });
    return { policy, result, metrics: summarize(result) };
  });
  return <div className="compare-grid">{rows.map(({ policy, metrics }) => <div className="compare-card" key={policy}>
    <div className="compare-title"><strong>{policy === 'static' ? 'Static batches' : 'Continuous batches'}</strong><span>{metrics.makespan} ticks</span></div>
    <div className="compare-track"><i style={{ width: `${Math.min(100, 100 * metrics.makespan / Math.max(...rows.map((r) => r.metrics.makespan), 1))}%` }} /></div>
    <div className="compare-stats"><span>Mean TTFT <b>{fmt(metrics.meanTtft)}</b></span><span>Output rate <b>{fmt(metrics.outputTokensPerTick, 2)} tok/tick</b></span></div>
  </div>)}</div>;
}

function CacheComparison({ requests, config }: { requests: RequestSpec[]; config: SimulationConfig }) {
  const rows = (['paged', 'contiguous'] as const).map((cacheMode) => {
    const result = simulate(requests, { ...config, cacheMode, kvBlockSize: config.kvBlockSize ?? 8 });
    const metrics = summarize(result);
    return { cacheMode, metrics, cache: result.cache! };
  });
  return <section className="panel comparison-panel"><div className="panel-head"><div><span className="section-kicker">05 / CACHE STRATEGY EXPERIMENT</span><h2>Incremental blocks vs full contiguous reservation</h2></div><span className="compare-badge">SAME WORKLOAD &amp; POOL</span></div><div className="compare-grid">{rows.map(({ cacheMode, metrics, cache }) => <article className="cache-compare-card" key={cacheMode}><div className="compare-title"><strong>{cacheMode === 'paged' ? 'Paged allocation' : 'Contiguous reservation'}</strong><span>{metrics.completedRequests}/{requests.length} done</span></div><div className="compare-stats"><span>Makespan <b>{metrics.makespan} ticks</b></span><span>Peak blocks <b>{cache.peakAllocatedBlocks}/{cache.totalBlocks}</b></span><span>Peak tail waste <b>{cache.peakInternalFragmentationTokens} tokens</b></span></div></article>)}</div><p className="compare-caption">The contiguous model reserves each request’s maximum sequence as adjacent blocks at admission. The paged model grows block tables as tokens materialize. Results are simulated and event-derived.</p></section>;
}

function FairnessComparison({ requests, config }: { requests: RequestSpec[]; config: SimulationConfig }) {
  const rows = (['fcfs', 'round_robin'] as TokenOrder[]).map((tokenOrder) => {
    const metrics = summarize(simulate(requests, { ...config, tokenOrder }));
    return { tokenOrder, metrics };
  });
  return <section className="panel comparison-panel"><div className="panel-head"><div><span className="section-kicker">06 / FAIRNESS EXPERIMENT</span><h2>FCFS token order vs rotating service</h2></div><span className="compare-badge">SAME WORKLOAD &amp; LIMITS</span></div><div className="compare-grid">{rows.map(({ tokenOrder, metrics }) => <article className="cache-compare-card" key={tokenOrder}><div className="compare-title"><strong>{tokenOrder === 'fcfs' ? 'FCFS order' : 'Round-robin order'}</strong><span>{fmt(metrics.meanTtft)} tick mean TTFT</span></div><div className="compare-stats"><span>TTFT Jain index <b>{fmt(metrics.ttftJainFairness, 3)}</b></span><span>TTFT spread <b>{fmt(metrics.ttftSpread)} ticks</b></span><span>Output rate <b>{fmt(metrics.outputTokensPerTick, 2)} tok/tick</b></span></div></article>)}</div><p className="compare-caption">Round-robin rotates the first active request at each tick boundary; FCFS keeps stable request order. TTFT Jain index is computed from inverse per-request TTFT, `1 / (TTFT + 1)`, for requests that emitted a token. Higher values mean first-token delays are more balanced.</p></section>;
}

function BudgetSweep({ requests, config }: { requests: RequestSpec[]; config: SimulationConfig }) {
  const rows = Array.from({ length: 8 }, (_, index) => {
    const tokenBudgetPerTick = index + 1;
    const result = simulate(requests, { ...config, tokenBudgetPerTick });
    return { tokenBudgetPerTick, metrics: summarize(result) };
  });
  const maxMakespan = Math.max(...rows.map((row) => row.metrics.makespan), 1);
  return <section className="panel comparison-panel"><div className="panel-head"><div><span className="section-kicker">07 / PARAMETER SWEEP</span><h2>What changes with the token budget?</h2></div><span className="compare-badge">1–8 TOKENS / TICK</span></div><div className="sweep-grid">{rows.map(({ tokenBudgetPerTick, metrics }) => <article className="sweep-cell" key={tokenBudgetPerTick}><div><b>{tokenBudgetPerTick}</b><span>tok/tick</span></div><i><em style={{ width: `${Math.max(2, metrics.makespan / maxMakespan * 100)}%` }} /></i><small>{metrics.makespan} ticks · {fmt(metrics.outputTokensPerTick, 2)} output tok/tick</small></article>)}</div><p className="compare-caption">Each point re-runs the same explicit workload and all other current settings through the deterministic simulation core.</p></section>;
}

export function Playground() {
  const [presetIndex, setPresetIndex] = useState(0);
  const [requests, setRequests] = useState(presets[0].requests);
  const [config, setConfig] = useState(initialConfig);
  const [generation, setGeneration] = useState<WorkloadOptions>({ count: 8, seed: 42, meanInterarrivalTicks: 2, minPromptTokens: 4, maxPromptTokens: 24, minOutputTokens: 3, maxOutputTokens: 12 });
  const [cursor, setCursor] = useState(0);
  const [speed, setSpeed] = useState(650);
  const [playing, setPlaying] = useState(false);
  const result = useMemo(() => simulate(requests, config), [requests, config]);
  const metrics = useMemo(() => summarize(result), [result]);
  const end = Math.max(result.makespan, ...requests.map((request) => request.arrivalTime), 1);
  const visibleOutput = result.events.filter((event) => event.type === 'token_emitted' && event.time <= cursor).length;
  const active = requests.filter((request) => ['Admitted', 'Prefill', 'Decode'].includes(stateAt(result, request, cursor))).length;
  const waiting = requests.filter((request) => stateAt(result, request, cursor) === 'Waiting').length;

  useEffect(() => { setCursor(0); setPlaying(false); }, [result]);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => setCursor((current) => {
      if (current >= end) { setPlaying(false); return current; }
      return current + 1;
    }), speed);
    return () => window.clearInterval(timer);
  }, [playing, speed, end]);

  const updateConfig = (key: keyof SimulationConfig, value: number | SchedulingPolicy | CacheMode | TokenOrder) => setConfig((current) => ({ ...current, [key]: value }));
  const blockState = useMemo(() => {
    const blocks = new Map<number, { owner: string; tokens: number }>();
    for (const event of result.events) {
      if (event.time > cursor || event.details?.blockId === undefined) continue;
      const id = Number(event.details.blockId);
      if (event.type === 'block_allocated') blocks.set(id, { owner: event.requestId, tokens: 0 });
      if (event.type === 'block_occupancy' && blocks.has(id)) blocks.set(id, { owner: event.requestId, tokens: Number(event.details.tokenCount) });
      if (event.type === 'block_released') blocks.delete(id);
    }
    return blocks;
  }, [result, cursor]);
  const loadPreset = (index: number) => { setPresetIndex(index); setRequests(presets[index].requests); };
  const updateRequest = (id: string, field: keyof RequestSpec, value: number) => {
    setPresetIndex(-1);
    setRequests((current) => current.map((request) => request.id === id ? { ...request, [field]: value } : request));
  };

  return <main className="app-shell">
    <header className="topbar"><a className="brand" href="#top"><span className="brand-mark">∿</span><span>LLM Serving<br /><b>Playground</b></span></a>
      <div className="topbar-note"><span className="live-dot" /> SIMULATION MODE <i /> GPU-FREE · DETERMINISTIC</div><a className="github-link" href="https://github.com/liyingliu/llm-serving-playground" target="_blank" rel="noreferrer">GitHub ↗</a></header>
    <section className="hero" id="top"><div><div className="eyebrow"><span>V0.3</span> SERVING EXPERIMENTS</div><h1>See the work<br /><em>behind every token.</em></h1><p>Explore how scheduling, prefill chunking, and physical KV blocks shape latency, throughput, and memory pressure — using a deterministic simulator that runs entirely in your browser.</p></div>
      <div className="hero-callout"><span className="callout-icon">◉</span><div><b>No model. No GPU. No guesswork.</b><small>Every metric below is calculated from this simulation’s event trace. Times are virtual ticks, never hardware benchmarks.</small></div></div></section>

    <div className="workspace-grid">
      <aside className="panel controls"><div className="panel-head"><div><span className="section-kicker">01 / EXPERIMENT</span><h2>Run configuration</h2></div><span className="gear">⌘</span></div>
        <label className="field-label" htmlFor="preset">Workload preset</label><select id="preset" value={presetIndex} onChange={(e) => Number(e.target.value) >= 0 && loadPreset(Number(e.target.value))}><option value="-1">Custom / generated requests</option>{presets.map((preset, i) => <option value={i} key={preset.label}>{preset.label}</option>)}</select>
        <div className="field"><label>Seeded workload generator</label><div className="generator-grid"><input aria-label="Random seed" type="number" min="0" max="4294967295" value={generation.seed} onChange={(e) => setGeneration((g) => ({ ...g, seed: Math.min(0xffff_ffff, Math.max(0, Number(e.target.value))) }))} /><input aria-label="Request count" type="number" min="1" max="100" value={generation.count} onChange={(e) => setGeneration((g) => ({ ...g, count: Math.min(100, Math.max(1, Number(e.target.value))) }))} /><input aria-label="Mean arrival spacing in ticks" type="number" min="0" step="0.5" value={generation.meanInterarrivalTicks} onChange={(e) => setGeneration((g) => ({ ...g, meanInterarrivalTicks: Math.max(0, Number(e.target.value)) }))} /></div><div className="generator-labels"><span>Seed</span><span>Requests</span><span>Mean spacing (ticks)</span></div><button className="generate-button" onClick={() => { setRequests(generateWorkload(generation)); setPresetIndex(-1); }}>Generate workload ↗</button><small>Prompt and output lengths are sampled within documented ranges.</small></div>
        <div className="field"><label htmlFor="policy">Scheduling policy</label><select id="policy" value={config.policy} onChange={(e) => updateConfig('policy', e.target.value as SchedulingPolicy)}><option value="continuous">Continuous batching</option><option value="static">Static batching</option></select><small>Continuous fills released slots at each tick boundary.</small></div>
        <div className="field-row"><div className="field"><label htmlFor="slots">Active slots</label><input id="slots" type="number" min="1" max="12" value={config.maxActiveRequests} onChange={(e) => updateConfig('maxActiveRequests', Math.max(1, Number(e.target.value)))} /></div><div className="field"><label htmlFor="budget">Token budget / tick</label><input id="budget" type="number" min="1" value={config.tokenBudgetPerTick} onChange={(e) => updateConfig('tokenBudgetPerTick', Math.max(1, Number(e.target.value)))} /></div></div>
        <div className="field-row"><div className="field"><label htmlFor="prefill-chunk">Prefill chunk size</label><input id="prefill-chunk" type="number" min="1" value={config.prefillChunkSize ?? config.tokenBudgetPerTick} onChange={(e) => updateConfig('prefillChunkSize', Math.max(1, Number(e.target.value)))} /></div><div className="field"><label htmlFor="token-order">Token service order</label><select id="token-order" value={config.tokenOrder ?? 'fcfs'} onChange={(e) => updateConfig('tokenOrder', e.target.value as TokenOrder)}><option value="fcfs">FCFS</option><option value="round_robin">Round-robin</option></select></div></div>
        <small className="field-help">Chunk size caps prompt work per request per tick. Round-robin rotates the first active request each tick.</small>
        <div className="field"><label htmlFor="cache-mode">KV allocation strategy</label><select id="cache-mode" value={config.cacheMode ?? 'reservation'} onChange={(e) => updateConfig('cacheMode', e.target.value as CacheMode)}><option value="paged">Paged blocks · incremental</option><option value="contiguous">Contiguous · full reservation</option><option value="reservation">Token reservation · V0.1</option></select><small>Paged growth can use non-adjacent free blocks. Contiguous reserves the full sequence.</small></div>
        {(config.cacheMode ?? 'reservation') !== 'reservation' && <div className="field-row"><div className="field"><label htmlFor="block-size">Block size</label><select id="block-size" value={config.kvBlockSize ?? 8} onChange={(e) => updateConfig('kvBlockSize', Number(e.target.value))}>{[4, 8, 16, 32].map((size) => <option key={size} value={size}>{size} tokens</option>)}</select></div><div className="field"><label htmlFor="kv">KV pool tokens</label><input id="kv" type="number" min={config.kvBlockSize ?? 8} step={config.kvBlockSize ?? 8} value={config.kvCapacityTokens} onChange={(e) => updateConfig('kvCapacityTokens', Math.max(config.kvBlockSize ?? 8, Number(e.target.value)))} /></div></div>}
        {(config.cacheMode ?? 'reservation') === 'reservation' && <div className="field"><div className="range-label"><label htmlFor="kv">KV reservation capacity</label><b>{config.kvCapacityTokens} tokens</b></div><input id="kv" type="range" min="16" max="256" step="8" value={config.kvCapacityTokens} onChange={(e) => updateConfig('kvCapacityTokens', Number(e.target.value))} /><small>Full prompt + output reservation per admitted request.</small></div>}
        <div className="control-note"><span>ⓘ</span><p>Every tick is virtual. Paged mode allocates fixed-size blocks as tokens materialize; this is not a hardware benchmark.</p></div>
        <details className="request-editor"><summary>Edit request lengths and arrivals <span>{requests.length} requests</span></summary><div className="editor-scroll"><table><thead><tr><th>ID</th><th>Arrive</th><th>Prompt</th><th>Output</th></tr></thead><tbody>{requests.map((request) => <tr key={request.id}><td>{request.id}</td>{(['arrivalTime', 'promptTokens', 'outputTokens'] as const).map((field) => <td key={field}><input aria-label={`${request.id} ${field}`} type="number" min="0" value={request[field]} onChange={(e) => updateRequest(request.id, field, Math.max(0, Number(e.target.value)))} /></td>)}</tr>)}</tbody></table></div></details>
        <div className="run-note"><span className="live-dot" /> RECOMPUTED FROM TRACE <span>●</span> SAME INPUT FOR COMPARISON</div>
        <div className="export-actions"><button onClick={() => downloadJson('llm-serving-config.json', { config, requests })}>Export config</button><button onClick={() => downloadJson('llm-serving-trace.json', result)}>Export trace</button></div>
      </aside>

      <section className="main-column"><div className="metric-grid">
        <Metric label="MEAN TTFT" value={`${fmt(metrics.meanTtft)} ticks`} detail="Arrival → first output token" />
        <Metric label="OUTPUT RATE" value={fmt(metrics.outputTokensPerTick, 2)} detail="Output tokens / makespan tick" />
        <Metric label="ACTIVE SLOTS" value={`${active} / ${config.maxActiveRequests}`} detail={`${waiting} waiting at cursor`} />
        <Metric label={result.cache ? 'KV BLOCKS' : 'KV RESERVED'} value={result.cache ? `${blockState.size} / ${result.cache.totalBlocks}` : `${result.requests.filter((r) => r.admittedAt !== undefined && r.admittedAt <= cursor && (r.completedAt === undefined || r.completedAt > cursor)).reduce((n, r) => n + r.reservedKvTokens, 0)} / ${config.kvCapacityTokens}`} detail={result.cache ? `${[...blockState.values()].reduce((n, block) => n + block.tokens, 0)} occupied tokens · ${result.cache.blockSize} per block` : 'Token capacity · full reservation'} />
      </div>

        <section className="panel timeline-panel"><div className="panel-head timeline-heading"><div><span className="section-kicker">02 / REQUEST TRACE</span><h2>Scheduler timeline</h2></div><div className="timeline-meta"><span><i className="legend-dot wait" /> Waiting</span><span><i className="legend-dot prefill" /> Prefill</span><span><i className="legend-dot decode" /> Decode</span><span><i className="legend-dot done" /> Complete</span></div></div>
          <div className="time-ruler"><span>REQUEST</span><div className="ruler-grid">{Array.from({ length: Math.min(8, end + 1) }, (_, i) => <span key={i}>{Math.round(i * end / Math.max(1, Math.min(7, end)))}</span>)}</div><span>STATE</span></div>
          <div className="request-rows">{result.requests.map((entry) => {
            const request = entry.request;
            const state = stateAt(result, request, cursor);
            const left = (request.arrivalTime / end) * 100;
            const admitted = entry.admittedAt;
            const done = entry.completedAt ?? end;
            const admissionPct = admitted === undefined ? 0 : Math.max(0, (admitted - request.arrivalTime) / end * 100);
            const prefillEnd = result.events.find((event) => event.requestId === request.id && event.type === 'prefill_progress' && event.details?.processed === event.details?.total)?.time ?? admitted;
            const prefillTicks = admitted === undefined || prefillEnd === undefined ? 0 : Math.max(0, (prefillEnd - admitted) / end * 100);
            const decodeStart = prefillEnd ?? admitted ?? 0;
            return <div className="request-row" key={request.id}><b className="request-id">{request.id}</b><div className="track"><div className="wait-bar" style={{ left: `${left}%`, width: `${admitted === undefined ? Math.max(0, (cursor - request.arrivalTime) / end * 100) : admissionPct}%` }} />{admitted !== undefined && <><div className="phase-bar prefill-bar" style={{ left: `${(admitted / end) * 100}%`, width: `${prefillTicks}%` }} /><div className="phase-bar decode-bar" style={{ left: `${(decodeStart / end) * 100}%`, width: `${Math.max(0, (done - decodeStart) / end * 100)}%` }} />{entry.completedAt !== undefined && <div className="complete-cap" style={{ left: `${(entry.completedAt / end) * 100}%` }} />}</>}</div><span className={`state-pill ${state.toLowerCase().replace(' ', '-')}`}>{state}</span></div>;
          })}</div>
          <div className="cursor-line" style={{ left: `calc(${cursor / end * 100}% + 112px - ${cursor / end * 240}px)` }}><span>T+{cursor}</span></div>
          <div className="scrubber"><button className="icon-button" aria-label="Reset" onClick={() => { setCursor(0); setPlaying(false); }}>↺</button><button className="play-button" aria-label={playing ? 'Pause' : 'Play'} onClick={() => setPlaying(!playing)}>{playing ? 'Ⅱ' : '▶'}</button><button className="icon-button" aria-label="Step backward" onClick={() => { setPlaying(false); setCursor((t) => Math.max(0, t - 1)); }}>‹</button><button className="icon-button" aria-label="Step forward" onClick={() => { setPlaying(false); setCursor((t) => Math.min(end, t + 1)); }}>›</button><input aria-label="Simulation time" type="range" min="0" max={end} value={cursor} onChange={(e) => { setPlaying(false); setCursor(Number(e.target.value)); }} /><b>{cursor} <small>/ {end} ticks</small></b><select aria-label="Playback speed" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}><option value="1100">0.5×</option><option value="650">1×</option><option value="300">2×</option></select></div>
        </section>

        {result.cache && <section className="panel block-panel"><div className="panel-head"><div><span className="section-kicker">03 / PHYSICAL KV POOL</span><h2>Block allocator at T+{cursor}</h2></div><span className="event-count">Peak {result.cache.peakAllocatedBlocks}/{result.cache.totalBlocks} blocks</span></div><div className="block-grid">{Array.from({ length: result.cache.totalBlocks }, (_, id) => { const block = blockState.get(id); return <div className={`block-tile ${block ? 'allocated' : ''}`} key={id}><span>B{id.toString().padStart(2, '0')}</span><div><i style={{ height: `${block ? Math.max(4, block.tokens / result.cache!.blockSize * 100) : 0}%` }} /></div><b>{block?.owner ?? 'FREE'}</b><small>{block ? `${block.tokens}/${result.cache!.blockSize}` : '—'}</small></div>; })}</div><div className="block-tables"><b>Request block tables</b>{result.requests.map((entry) => { const liveIds = [...blockState.entries()].filter(([, block]) => block.owner === entry.request.id).map(([id]) => id); const ids = liveIds.length ? liveIds : entry.blockTable ?? []; return <span key={entry.request.id}>{entry.request.id} <i>{ids.length ? ids.map((id) => `B${id.toString().padStart(2, '0')}`).join(' → ') : '—'}</i></span>; })}</div><p className="block-caption">Tiles are reconstructed from allocation, occupancy, and release events at the replay cursor. Peak internal fragmentation: {result.cache.peakInternalFragmentationTokens} tokens.</p></section>}

        <div className="lower-grid"><section className="panel decision-panel"><div className="panel-head"><div><span className="section-kicker">03 / DECISION INSPECTOR</span><h2>What happened at T+{cursor}</h2></div><span className="event-count">{result.events.filter((e) => e.time <= cursor).length} events</span></div><div className="decision-list">{result.events.filter((event) => event.time <= cursor).slice(-5).reverse().map((event) => <div className="decision-row" key={event.sequence}><span className={`event-dot ${event.type}`} /><time>T+{event.time}</time><b>{event.requestId}</b><span>{event.type.replaceAll('_', ' ')}</span></div>)}{!result.events.some((event) => event.time <= cursor) && <p className="empty-state">No events yet. Start playback to inspect scheduler decisions.</p>}</div><div className="decision-foot">Visible output tokens <b>{visibleOutput}</b><span>of {result.totalOutputTokens}</span></div></section>
          <section className="panel assumptions"><div className="panel-head"><div><span className="section-kicker">MODEL NOTES</span><h2>Read the simulation</h2></div><span className="book-icon">▤</span></div><p><b>One tick</b> is one scheduling iteration. It has no real-time duration.</p><p><b>Token budget</b> is shared in request order. Prefill consumes prompt tokens; decode emits one token at a time.</p><p><b>KV blocks</b> store processed prompt and emitted output tokens. Paged mode grows on demand; contiguous mode reserves the maximum sequence.</p><a href="#methodology">Open methodology ↓</a></section></div>
      </section>
    </div>

    <section className="panel comparison-panel"><div className="panel-head"><div><span className="section-kicker">04 / POLICY COMPARISON</span><h2>Same workload. Different admission rule.</h2></div><span className="compare-badge">IDENTICAL REQUESTS &amp; RESOURCES</span></div><Comparison requests={requests} config={config} /><p className="compare-caption">Static batching waits for a cohort to finish before admitting the next cohort. Continuous batching fills available slots at tick boundaries. Neither result is a hardware benchmark.</p></section>
    <CacheComparison requests={requests} config={config} />
    <FairnessComparison requests={requests} config={config} />
    <BudgetSweep requests={requests} config={config} />

    <section className="methodology" id="methodology"><div><span className="section-kicker">METHOD</span><h2>Transparent by design.</h2></div><p>Arrivals and admissions are processed at tick boundaries. The configured token budget is distributed in FCFS or rotating request order; prefill chunks cap prompt work per request per tick, while decode emits one token per unit. Completed requests release their slot and KV allocation at the end of the tick. TTFT is first output emission minus arrival; output rate is emitted output tokens divided by makespan ticks.</p><div className="method-tags"><span>Deterministic</span><span>Browser-only</span><span>Trace-derived metrics</span><span>Local JSON export</span><span>No real model execution</span></div></section>
    <footer><span>LLM SERVING PLAYGROUND <b>·</b> SIMULATED SYSTEMS, CLEAR ASSUMPTIONS</span><span>Open source learning tool · MIT License</span></footer>
  </main>;
}
