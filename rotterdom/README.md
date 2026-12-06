# Rotterdom

A lightweight harness for any OpenAI-compatible `/chat/completions` endpoint: LM Studio, Ollama, OpenRouter and compatible hosted services. Includes the Supporter decision adapter; watcher mode remains unsupported.

Version 0.2.5 requires Domios 1.24.0. Build with `node scripts/build-plugin.mjs rotterdom`; test the built QuickJS-compatible bundle with `node rotterdom/plugin.test.cjs`.

Configure `endpoints: [{id, baseUrl, models, secret?}]`, `profiles: [{id, name, endpoint, model, systemPrompt, root, allow, deny, readOnly?, params?, budgets}]` and `defaultProfile`. `baseUrl` includes the API prefix (usually `/v1`). Optional `secret` names a plugin-scoped stored secret; secrets never belong in config or history. Remote endpoints require `codeterm plugin settings rotterdom --allow-host host:port`.

Custom and host fragments preserve exact whitespace, including an empty custom section. Sampling accepts temperature, top_p and seed. Profiles may set `params.enable_thinking: false` for compatible endpoints to request visible output without hidden reasoning; it is sent as `chat_template_kwargs.enable_thinking`. Omission preserves the endpoint default. Budgets require positive integers: tokens (up to 1,000,000), turns (up to 100 model responses), deadlineMs (up to one hour). Endpoints must report token usage; unreported usage fails closed. Token usage includes input and output across every request. A response can consume the remaining budget before the host can refuse its tool calls.

Tools: shell, read_file, write_file, edit_file, glob, search. Only allowed tools are offered; dispatch enforces the same policy. Deny wins, `deny: ["*"]` refuses everything, and readOnly disables shell and file mutations. Unknown tools and undeclared arguments are refused. An arbitrary shell can write outside the root: granting shell cannot enforce path or command restrictions. File tools reject traversal, symlinks, Windows device names and stale content. Writes use a lock and atomic replacement. The confinement check does not protect against another process racing filesystem symlink changes.

History is saved atomically under the running instance's `rotterdom/session-<id>.json`. Each tool call is claimed durably before execution and completed durably after execution. A crash after claiming produces an unconfirmed result on recovery; it never re-executes the call. Reusing a call id with changed arguments is refused. Persistence failure stops execution. Closing a busy session cancels pending jobs; its uncertain tool effects remain in the ledger.

Host filesystem and subprocess grants remain the outer ceiling. Project roots are read-only until the owner explicitly grants `project_write` through Domios. This also applies in DEV; a denied file operation reports failure. Search caps entries, depth, file size and returned matches; file read/write limits are 128 KiB. Shell timeout is at most 120 seconds and also bounded by the remaining deadline.

The native wire, tool specification, transcript and instance CLI helpers derive from the retired LM Studio router at cc011d8. Endpoint request construction retains its OpenAI wire approach, with profile policy and budgets replacing the original unrestricted tool set.

## Domios chat

Open with `codeterm tab new --chat-backend rotterdom --config '{"profile":"coding"}'`. The provider picker exposes configured models and profiles as presets. Routed sends use the native loop and poll the resulting Chat UI transcript. Busy sessions refuse overlapping turns and model switches. Session ids equal tab ids; reopening the same tab recovers the saved history, without replaying pending calls. `systemPrompt` in session config overrides the profile verbatim, including an empty string. Model changes retain the profile policy and require a model configured for its endpoint.

## Predefined profiles

Omit `profiles`, configure `root`, `model`, and `endpoints`, and choose Coding, Reader, Domios Inspector or Domios Operator. Custom profiles replace these definitions and preserve their system prompts exactly. Coding has shell, files, search and a native report tool. Reader has file read and search only. Inspector exposes structured identify, tab, plan, memory and Blueprint reads, without arbitrary CLI or shell. Operator adds scoped describe, send, report, Blueprint input and stop actions. Its `targets: {tabs: [], plans: [], blueprints: []}` starts empty; configure exact ids before these actions can run.

Domios commands use argv and stdin, never model-authored shell strings. They resolve the running instance's CLI and inherit the session's host-owned tab/API identity. A target must pass both the profile's target list and the CLI's own authorization. Messages and reports go through `--from-pad -` with stdin. Read-only profiles exclude all mutating Domios commands.

## Project approval

After configuring an existing absolute root, the owner approves `codeterm plugin config rotterdom --grant project_write` and reloads the plugin. The host snapshots the canonical configured roots in `grants.yaml`. A new root requires a new approval; `--revoke project_write` clears write grants. Never edit grants from a model tool. The plugin declares generic `projectFiles` setting selectors, not an unrestricted filesystem permission. Arbitrary shell remains a separate broad subprocess grant and is excluded from read-only profiles.

## Blueprint Agent stage

The host exposes an `agent` step for providers declaring `chatBackend.agentTasks`. Use `provider: rotterdom`, a configured `profile`, `task`, `deadline_ms`, `max_tokens` and `max_turns`; its input and output are text. The output is structured JSON: `{status, output, error?}`. Status is `done`, `failed`, `cancelled` or `deadline_exceeded`; the pipeline routes `done` or `failed`. The final assistant response is parsed as JSON when possible, otherwise returned as a string.

The stage shrinks the profile budgets to the requested limits. The exact profile prompt remains unchanged; the task and preceding stage output are user inputs. Task history and a completion ledger persist independently under `task_<runId>`. Repeating an already claimed task returns its saved result or an unconfirmed refusal, never reruns it. Stage results route through Blueprint; the native `report` tool is disabled for stage tasks. Deadline and graph abort interrupt the host wait and cancel subprocess jobs; an unfinished write stays unconfirmed. No timer or poll loop advances an Agent stage.

## Supporter decision mode

Rotterdom supplies choice, noul and score through the configured endpoint's `/chat/completions`. It discovers the decision catalogue from that endpoint's `/models`, independently of the configured chat model list. Configure `decision: {profile: reader}` to choose a profile; otherwise `defaultProfile` supplies the endpoint, model and request budgets. Decision mode requires no project root or tool grants. It never runs profile tools, uses profile endpoint secrets when configured, and accepts no separate Supporter token (`tokenMode: none`).

Run `codeterm supporter models`, then `codeterm supporter use rotterdom --model <listed-id>`. Model selection is kept separate from chat sessions. The endpoint must support OpenAI structured JSON output (`response_format: json_schema`). Model probabilities and confidence are estimates, not calibrated authorization evidence. Named questions share one request and return endpoint token usage when available. Each request is bounded by the caller's remaining deadline and profile deadline budget; invalid JSON, missing answers, invalid probabilities, HTTP failures and expired deadlines fail closed. No retry or watcher is involved.


## Prompt layers and native authority

Normal sessions compose one Rotterdom base, the host's opaque `ctx.systemPrompt`, and a replaceable custom section in that order. The base records the actual tab, project root and model, and renders guidance only for the effective offered catalogue. Profile `systemPrompt` supplies the default custom section; opening `customPrompt` replaces that section. Host configuration uses `hostSystemPrompt` and `customPrompt`; the ambiguous session `config.systemPrompt` is rejected. No Domios manual is copied into this plugin.

Profiles and sessions may explicitly select `promptMode: normal | full_custom`. Full custom uses only the custom text while the same deterministic tool, target and daemon authority checks remain. `setSessionPrompt(sessionId, {customPrompt, promptMode?})` replaces custom text only while idle, persists it, and affects the next request. It cannot replace host context or change an in-flight request. Debug logs record layer names and byte lengths only. System fragments are limited to 256 KiB each, composed normal text to 288 KiB, an explicitly configured project `context` to 16 KiB, and the project-root label to 4 KiB. No project context is discovered outside the approved root.

Native Domios tools require a real opening `bindingNonce` and the host-injected own-tab execution environment. Profile configuration cannot supply that authority. Reads cover identify/tab/agent/plan/memory inspection. Effectful tools additionally require an allowed shell-equivalent effect policy, a writable host grant, no read-only/denied-shell restriction, their own explicit allow entry, and any configured target scope (`tabs`, `plans`, `blueprints`, `providers`, `memoryAreas`). An omitted target scope hides scoped tools. The daemon independently authorizes every invocation. `runAgentTask` has no own-tab context and advertises no native Domios controls.

Control payloads are staged in the actual caller's pad and passed as argv file references to the instance CLI, never as shell-evaluated commands or model-provided environment. Unconfirmed effects retain their claim, including a matching effect attempted under a new call ID. No automatic payload retry, privilege fallback, or caller/credential override is provided. File operations retain exact stale-content checks, unique replacements, root confinement and bounded search. Shell remains explicitly unconfined and requires permission.

## Follow-up boundaries

The optional `inboundBoundary`, `consumeInboundBoundary`, and `inboundBoundaryStatus` ports use exact session/nonce/run/round/boundary identity. A native Domios boundary is published only after a matched own CLI result is persisted and all sibling tool results are complete; it pauses before the next request. File/shell/prose results do not create this boundary. Empty native batches release it. Idle admission targets the next fresh run, round zero.

A consumed batch atomically persists the original send IDs, their context append and receipt. Source user rows use those original IDs. Duplicate identical claims return the receipt; changed text is refused. A persistence exception freezes admission as unknown. Status reads metadata from persisted history without replaying payloads. Batches are limited to eight claims and 128 KiB combined text, with at most 1024 retained claim identities and 2048 receipts. History storage is limited to less than 1 MiB; existing usage retains its most recent 1024 records. No uncertain effect is replayed after reload or cancellation.

Source stream fixtures run with `npx tsx rotterdom/stream.test.mjs`; bundle fixtures still require canonical generation followed by `node rotterdom/plugin.test.cjs`.

<!-- revision: 2 -->
