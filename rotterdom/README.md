# Rotterdom

A lightweight, open, modular harness for OpenAI-compatible `/chat/completions` endpoints (LM Studio, Ollama, OpenRouter, hosted services) and built-in decision-only endpoints (TypeSafe Jev / System One). Watcher mode remains unsupported.

Version 0.2.10 requires Domios 1.24.0. Build with `node scripts/build-plugin.mjs rotterdom`; test the built QuickJS-compatible bundle with `node rotterdom/plugin.test.cjs` and source fixtures with `npx tsx --test rotterdom/stream.test.mjs rotterdom/architecture.test.mjs rotterdom/context.test.mjs`.

## Architecture

`rotterdom/src/` is organized into single-responsibility QuickJS-compatible modules (`hostIoJobs: true`):

- `providers/` (`types.ts`, `decisionValidation.ts`, `openai.ts`, `jev.ts`, `registry.ts`): one typed `ProviderAdapter` interface and registry with explicit discriminated `kind` (`openai_chat` | `decision_only`).
- `catalog.ts`: single authoritative `ModelSpec` catalogue combining shorthand/structured config declarations with bounded, config-fingerprint-cached `/models` discovery (`context_length`, `max_context_length`, `max_model_len`, `n_ctx`, `meta.n_ctx_train`; `null` when unreported, never fabricated). Failed discovery never poisons configured declarations or caches stale errors as fresh. Feeds both `listModels()` (`PluginModel`) and `decisionModel.models()` (`DecisionModelInfo`) without duplicate probes.
- `profiles.data.json`, `profiles.ts`, `specializations.ts`, `profileCommands.ts`: open data-driven Layer-1 base prompt and predefined profiles, strict `deny_unknown_fields` validation for host-delivered `ctx.specialization` and `ctx.identity`, exclusive tool allowlists, verified `plugin:<id>:<verb>` external tool support, and `onAgentCommand` `profile list|show|set` verbs (never exposing secrets).
- `prompt.ts`: the single 4-layer system-prompt composer boundary.
- `loop.ts`: shared turn/budget/claim/execute/complete/recover execution core backing both `harness.ts` (interactive `ChatBackend` with streaming and Relay tool-boundary handshake) and `agent.ts` (isolated Blueprint `runAgentTask` / `abortAgentTask`).
- `context.ts`: context window resolution (`profile.context.windowTokens` → model catalogue `contextWindow` → `null`), Gauge-aligned `TurnContext` reporting (`sessionInfo`), atomic turn grouping, pre-request threshold compaction (`mode: "compact"`) with truthful UI markers, and zero-summarization sliding-window mode (`mode: "limited"`) with Layer-1 identity pinned.
- `policy.ts`, `toolspec.ts`, `toolwire.ts`, `domios.ts`, `runtime.ts`, `history.ts`, `inbound.ts`, `stream.ts`, `config.ts`, `adapters.ts`, `decision.ts`, `plugin.ts`.

## Configuration & endpoints

Configure `endpoints: [{id, kind?, adapter?, baseUrl, models, secret?, group?, displayName?}]`, optional `profiles`, `defaultProfile`, and optional `decision: { profile? | endpoint?, model?, deadlineMs?, tokens? }`.

- `kind` defaults to `openai_chat`. `models` accepts shorthand model ids or structured declarations `{ id, displayName?, contextWindow?, maxOutputTokens?, vision?, capabilities?, group?, description?, available? }`. Main agent requests derive `max_tokens` from `maxOutputTokens` or a `32768` default (bounded by remaining context and run budget), while compaction (`1024`) and decision (`4096`) keep their small caps. Completions ending with `finish_reason: "length"` recover automatically up to 3 consecutive times with a recoverable `warning` transcript row (never executing truncated tool calls). Image attachments resolve `models[].vision` (else `GET /props` `modalities.vision`): vision models receive OpenAI `image_url` content parts while non-vision models save the image in the session working area, include its path in the turn text, and emit a notice row (`this model cannot see images; saved as <path>`). History stores images strictly by reference (path/sha256, never inline base64), and compaction drops old image parts down to `[image: <path>]`.
- Optional `secret` names a plugin-scoped stored secret; secrets never enter config, history, logs, or `profile show` output. Remote endpoints require `codeterm plugin settings rotterdom --allow-host host:port`.
- Sampling accepts `temperature`, `top_p`, `seed`, and `enable_thinking` (`chat_template_kwargs.enable_thinking`). Budgets require positive integers: `tokens` (<= 1,000,000), `turns` (<= 100), `deadlineMs` (<= 3,600,000). Endpoints must report token usage; unreported usage fails closed.

## Prompt layers & open inspection

Normal sessions compose ordered layers through `prompt.ts` (the sole prompt boundary):

1. **Layer 1 — Harness base**: open data-driven base prompt (`profiles.data.json`, or `specialization.basePrompt` when supplied) plus mandatory host-supplied identity facts (`ctx.identity`: `Rotterdom`, `tabId`, `teamId` when bound, `role` when present, `cwd`, `model`), offered tool catalogue with compact guidance, and effective policy limits.
2. **Layer 2 — Host context**: Domios-owned opaque `ctx.systemPrompt`, never rewritten.
3. **Layer 3 — Task/session custom section**: top-level `ctx.customPrompt` (or profile default `systemPrompt`), replaceable while idle via `setSessionPrompt(sessionId, { customPrompt, promptMode? })`, taking effect on the next request.
4. **Layer 4 — Full custom mode**: explicit typed opt-in via `promptMode: "full_custom"` (`ctx.promptMode > specialization.promptMode > profile default`). Replaces layers 1–3 without broadening offered tools or policy.

Debug logs (`[rotterdom.prompt]`) record layer names and byte/char lengths only — never prompt content. Ambiguous fields under `ctx.config` (`systemPrompt`, `customPrompt`, `promptMode`, `specialization`, `identity`) are rejected.

Inspect and manage open profiles via `domios plugin rotterdom`:

- `domios plugin rotterdom profile list` — lists available profiles with id, source provenance, revision, promptMode, toolPolicy, and editability.
- `domios plugin rotterdom profile show <id>` — returns open profile data, provenance, rendered 4-layer preview, and exact offered tool schemas with zero secrets.
- `domios plugin rotterdom profile set <id> --from-pad -` — validates and persists an owner-visible incremented revision for editable `user` profiles; refuses `bundled`/read-only sources, secret fields, and any privilege-broadening edit.

## Specializations, exclusive allowlists & external plugin tools

Host-validated specializations arrive at top-level `openSession(ctx.specialization)` (strict `deny_unknown_fields`, camelCase wire shape matching `@codeterm/plugin-sdk` `SessionSpecialization`), carrying `id`, `harness: "rotterdom"`, `source`, optional `revision`, `displayName`, `summary`, `basePrompt`, `promptMode`, Sieve-aligned `context`, `tools: { policy: "default" | "exclusive", allow, deny? }`, and host-verified `pluginVerbs`.

- When `tools.policy === "exclusive"`, `offeredTools` exposes strictly `allow` minus `deny` minus readOnly/host restrictions — zero generic coding tools and zero unlisted Domios tools.
- Verified `plugin:<plugin-id>:<verb>` tools execute through the single authenticated Domios instance-CLI path (`domios.ts`: `--json plugin <id> <verb> ...` with `--from-pad -` stdin, never shell strings) under the owning plugin's own grants and policy. Reserved `plugin` management subcommands and smuggled body-source flags (`--from-file`, `--from-pad`, `--stdin`) are rejected.

## Context management, History v2 & bounded call ledger

Profiles configure context handling under `context: { mode: "compact" | "limited", windowTokens?, compactThreshold?, reserveOutputTokens?, keepRecentTurns?, pinnedState?, pinInitialUserTurn?, compactInstructions? }` (default `mode: "compact"`, `compactThreshold: 0.80`; a predefined `"limited"` profile is bundled in `profiles.data.json`). Optional `compactInstructions` (<= 4 KiB) appends domain-specific preservation focus to the strictly tool-less compaction call and is persisted in the session history alongside `promptMode`, `customPrompt`, `basePrompt`/specialization metadata, and `pinnedState` so session reload restores them intact.

- **Window resolution & chip telemetry**: effective `contextWindow` resolves `profile.context.windowTokens` → model catalogue `contextWindow` → `null` (never fabricated), separate from per-run cumulative `budgets.tokens`. `sessionInfo(sessionId)` reports Gauge's shared `TurnContext` (`{ used_tokens, window_tokens, compaction_threshold_tokens?, cost_usd: null, source: "rotterdom" }`): `compaction_threshold_tokens` is emitted only in `compact` mode with a known window, omitted in `limited` mode or when `window_tokens` is `0` (unknown), and `used_tokens` drops immediately after compaction.
- **Compaction mode (`mode: "compact"`)**: before every model request (including tool-call boundaries inside a running turn, never mid-tool or with unresolved tool calls), estimated occupancy combines the last measured `usage.input` with turns appended since (including tool results), using an output reserve consistent with the model's output budget (`min(maxOutputTokens, floor(contextWindow * 0.25))` unless explicitly configured) so `prompt + reserve <= contextWindow`. Once occupancy crosses `floor((contextWindow - reserveOutputTokens) * compactThreshold)`, older completed atomic turn groups are summarized via a strictly window-bounded tool-less call (excerpting bulky tool outputs head/tail so the compaction request always fits) while preserving freshly composed 4-layer prompt layers, optional `pinnedState`/`pinInitialUserTurn`, recent atomic call/result groups, and pending tool results. Persists atomically before the next completion request and emits reload-safe `timelineMarker: { kind: "context_compaction" }` + `systemSubtype: "compact_summary"` rows. The summary request switches thinking off where the endpoint is known to take `enable_thinking` and strips inline `<think>` blocks; an empty, reasoning-only or unusable answer is retried once with a stricter, shorter, tool-less prompt (thinking off when the endpoint reasoned), and if that also fails the dropped turns fold into a deterministic extractive summary (goals, decisions, files touched, commands, open task) with a `warning` row. If the summary request gets no answer (server unreachable or refusing), Rotterdom falls back to deterministic trimming (eliding old tool outputs with a marker while keeping the system prompt, prior summary, recent turns, and call ledger); turns it drops from the window fold into an extractive summary, never leaving the session without one. It emits a visible `warning` row and continues the turn.
- **Limited-context mode (`mode: "limited"`)**: requires a known `contextWindow`, makes zero summarization calls, always keeps Layer-1 harness identity pinned (or explicit `full_custom`), preserves `pinnedState`, `pinInitialUserTurn`, and pending tool results, evicts older atomic groups with a non-summary `systemSubtype: "context_epoch_boundary"` notice, and fails closed on indivisible overflow.
- **History v4 append-only transcript & bounded call ledger**: each session persists as an append-only JSONL transcript under `<dataDir>/<pluginId>/session-<id>.t<n>.jsonl` (header, profile, state, compaction, ctx, turn, event, meter, usage, ledger and fp records) that is never rewritten or trimmed: compaction and context trimming change only the in-memory model context and the persisted `ctx` window, never stored turns. A save writes only its delta (host `appendFile` on 1.24.1+; on older hosts it rewrites just the tail segment, capped at 128 KiB). Segments rotate at 256 KiB behind a small checkpoint (`session-<id>.t<n>.ckpt.json`: state, ledger, fingerprints, usage, events — never transcript; only the newest 4 are kept), so the log has no total size limit. Saves of a session are serialized; a load never moves the save base, a save without one continues the log on disk, and a write that reported failure is reconciled by ordinal so landed records are never duplicated. A torn or partly read tail is never appended to or rewritten (the next save opens a new segment). Load reads the newest checkpoint and the tail: the model context (latest summary + window, within a 4 MiB load budget, with a visible warning row when cut) and the newest 300 rows; older rows page in on demand through the `historyPage` verb (opaque cursors bound to the log generation; paged and restored rows keep their record's id and write time, and the page floor follows rows trimmed from memory). Reads use chunked ranged reads (`readFileRange`, else the 4 MiB tail window plus head with a logged warning), skip and log a corrupt line, and ignore stale segments of another generation; non-JSONL garbage fails closed without touching disk. A v3 log (`session-<id>.jsonl`, any size) loads once and migrates into a new v4 log on the next save, leaving the legacy files in place. Completed usage retains the most recent 1024 records. Full `CallRecord`s stay bounded to a recent window (`LEDGER_RECENT_LIMIT = 64`, byte-bounded), while older settled/uncertain calls fold into bounded compact fingerprints (`{ id, argsDigest, state }`, capped at `CALL_FINGERPRINT_LIMIT = 2048`) preserving at-most-once and altered-argument collision refusal across compaction, eviction, and reload; hitting the fingerprint cap refuses new tool admission truthfully (requiring a fresh session, never silently evicting).

## Native tools & follow-up boundaries

Native Domios tools require a real opening `bindingNonce` and host-injected own-tab execution environment (`runAgentTask` remains isolated with no own-tab binding). Fallback tool call IDs are scoped per `(session, run, round)` via `finishToolCalls(parts, scope)`.

Optional `inboundBoundary`, `consumeInboundBoundary`, and `inboundBoundaryStatus` enforce exact session/nonce/run/round/boundary identity, pausing only after confirmed native Domios results and completed sibling tools.

## Supporter decision mode & built-in `decision_only` slot

Rotterdom supports both:

- `kind: "openai_chat"` endpoints via strict OpenAI JSON-schema `/chat/completions` (probabilities are uncalibrated model estimates).
- `kind: "decision_only"` endpoints (`adapter: "jev"` / `"typesafe_system_one"`) via the TypeSafe System One wire protocol (`{ model, state, questions }` -> `{ answers, usage? }` across `choice`, `noul`, and `score`, reusing `@codeterm/plugin-sdk` `Decision*` types exclusively with calibrated choice confidence).

Both read from the shared `catalog.ts` model catalogue without duplicate probes and fail closed (`timeout`, `transport`, `unavailable`, `invalid_response`) with zero retries. Any `decision_only` provider/model declares `{ toolCalls: false, streaming: false, reasoning: false, decisionOnly: true }`, always offers `[]` tools, and is refused for `openSession`, `setModel`, and `runAgentTask`.

<!-- revision: 4 -->
