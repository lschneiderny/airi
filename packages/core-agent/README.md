# Core Agent

`@proj-airi/core-agent` owns scheduling, context composition, tool rounds, and generation events. Stage applications provide persistence and UI through its ports. Provider registration and configuration belong to `provider-inference`. Authentication and Flux billing belong to the gateway.

## Conversation and protocol projection

`Conversation` contains ordered `Turn` values. `UserTurn` owns user content. `SystemTurn` owns instructions or application context. Its authority distinguishes system instructions, developer instructions, and context data. Application context does not gain instruction authority merely because the application supplied it.

`AssistantTurn` owns an ordered `rounds` array. One round represents one model invocation and all tool executions it requested, including parallel calls. Its content references tool invocations; each invocation owns its call and result once. The provider call id correlates results within that round. Tool reruns use the AIRI invocation id to distinguish repeated provider call ids. A run id refers to a real scheduler execution, not the number of rounds. Imported history has no model-call metadata when that information is unavailable.

`StreamOptions.maxSteps` limits model decision rounds. It defaults to 30. One decision round can contain any number of tool calls. The runtime settles every call in the final allowed round. It then stores `AssistantTurn.stopReason` and emits `StreamEvent` with `type: 'step-limit'`. The checkpoint does not report business completion. A later request can continue from its exact tool receipts. Set a larger value for tasks that need more model decisions. Do not add a tool-count limit to enforce this policy.

`ProviderContinuation` stores each protocol's own SDK message type: Chat `Message[]` or Responses `ItemParam[]`.

`streamFrom` selects the configured provider capability before request projection. The Chat adapter renders Chat Completions messages. The Responses adapter renders native Items directly from the same context. Chat array compatibility cannot change Responses input. Both projections leave the context snapshot unchanged.

`streamFrom` retries a request up to three times when the provider returns HTTP 408, 429, or 5xx before any stream event reaches the caller. It waits for the `Retry-After` delay when the header is readable, or 3s, 6s, and 12s otherwise. A `Retry-After` longer than 30s fails at once. Other statuses, network failures, and failures after output or tool calls fail at once, so text and tool side effects never repeat. `abortSignal` also cancels a pending wait.

When a caller supplies `resolveStep`, `streamFrom` reads current settings before each model request. It resolves the first request before projecting the conversation. A continuation scope change starts a new SDK stream. Completed rounds and usage remain in one assistant turn. The callback returns the current tools and header overrides for each request.

`prepareConversation` runs before every provider request, including tool continuations. It receives the original context plus every settled generation round.
Its target includes the resolved request, native continuation scope, and `measureContextBytes` for context and current tool schemas.
The byte measurement uses the protocol projection and current system prompt. It is not a provider token count.
The callback returns a request copy. Stored history and complete generation records stay unchanged.
Stage also uses this callback for audio projection and conversation Compact.

Stage defaults Compact to Off. Each model request measures its projected messages and tool schemas.
OpenAI Responses can count tokens for that same input. Chat Completions uses a local estimate.
A slow or unavailable count falls back to the local result. Opaque audio, files, and encrypted state have no local estimate.
When the model window is known, tokens set the soft threshold. Byte measurements serve as a scheduling fallback.
Each resolved model supplies its catalog context window and output limit, when available.
The estimated soft threshold subtracts the request output cap and a safety margin from that window.
Without an explicit output cap, the policy reserves up to 4,096 tokens from the declared model output maximum.
The safety margin is 5%, at least 256 tokens, capped at one quarter of small windows.
Each remaining token allows one text byte. This estimate is not a tokenizer bound or measured usage.
Without window metadata, the fallback schedules compaction at 256 KiB.
Explicit vision support separates inline image bytes from text and tool-schema bytes.
Missing vision metadata counts image bytes toward the soft threshold. PDF and ordinary text remain in it.
Images still consume provider context. The provider is authoritative about image and actual token limits.
Provider context errors after tool execution stop the run without automatically replaying settled tools.
Synchronous and Background scheduling use the same soft threshold and projection.
Both modes share snapshots, summary generation, delta merging, and stale-result checks.
Changing modes invalidates only summary work. It does not cancel tool execution.
The background model receives a frozen prefix with no tools. New rounds continue while its summary runs.
A matching prefix can merge its summary with later content. Changed prefixes, cancellation, session clear and provider changes discard stale work.
Owner messages, Host notices, tool identities, arguments and text receipts remain exact. Old images and assistant narratives become context-level summaries.
Pending, failed and opaque rounds stay intact. A counted retained floor must fit after the output reserve.
Estimates guide Compact scheduling and context inspection. Request admission uses provider or local tokenizer counts.
An ineffective summary suppresses its exact prefix. Newly eligible observations can start a different snapshot without retrying the failed job.
The estimate does not certify the provider's token window or the factual accuracy of a model summary.

`contextCompaction` records the compression status, the summarized rounds, and the model-decision and tool-call identities that remain.
It stores no authorization and no execution state.
Compact does not mark an unverified task complete.
It does not grant execution permission.
A delivered input or a zero exit code stays unverified after compression.
A real-model run has not shown that Compact keeps the goal and the unverified work.

The chat orchestrator forwards a send's `resolveStep` and adds no prompt text. It resolves the first step before it renders the display projection, puts that step's `systemPrompt` in place of the system message, and reuses the step for the first request. Hooks, `onPromptProjection`, and diagnostics therefore show the system prompt that the provider receives. A step's optional `promptReport` reaches `onPromptProjection` unchanged.

To cap each request's output, set `StreamOptions.maxTokens`. Chat sends `max_tokens`, and Responses sends `max_output_tokens`.
A `resolveStep` cap overrides the caller's cap. If the step omits its cap, the caller's cap applies.
If both omit it, the provider's default applies.

The cap applies to each tool continuation, not the whole turn. Providers enforce the value and define how reasoning tokens count.
This option adds no UI setting.

```ts
await streamFrom({
  model: 'selected-model',
  chatProvider: selectedProvider,
  conversation: {
    turns: [{
      id: 'input-1',
      type: 'user',
      content: [{ type: 'text', text: 'Hello' }],
    }],
  },
})
```

The existing session store uses Chat-shaped UI records. The orchestrator decodes those records at the storage boundary, then composes runtime context as structured segments. Chat sends, vision inputs, and Spark notifications use the same generation contract. Hooks and the plugin bridge receive a separate display projection. That projection is text-only and excludes native continuation data and media payloads. Images, audio, and files become labels, including tool results.

Runtime context keeps one bucket per writer. `replace-self` replaces the writer's entries, and `append-self` adds an event.
`removeWriter()` removes one writer's entries, for example after its module leaves.

The chat runtime calls `context.snapshot(sessionId)` once per request, when the prompt is composed. A host can add entries there that belong to this one request, and keeps them out of its registry. The `before-compose` hooks see no contexts yet.

## Turn history

`submitNotice(target, options)` executes an already committed text notice.
The target names its session, message, source, and session generation.
The runtime checks that identity again when its FIFO starts and before
projection, uses history through that exact trigger, and appends no second
user message. The host owns storage receipts, announcement admission, and
deduplication. Ordinary `submit` retains its existing-message early return.
Use this operation for an accepted external result, never to replay an owner
turn or a generation that already began executing tools.

`getContextWindow` limits conversation turns, including the current input's turn. Each turn contains a user group and its assistant replies and tool exchanges.
Consecutive messages from the same role stay together, including groups joined by manual deletion. System messages do not count toward the limit.
When the limit is exceeded, the newest `ceil(limit * 0.9)` turns remain. The retained start stays fixed until the limit is exceeded again.
The runtime scans backward through the needed turns instead of rebuilding an index for all saved history on each send.
An omitted limit or `-1` keeps all history. `0` sends only the current input and system messages. Saved chat records stay intact.

The marker parser recovers near-miss spellings of the host's recoverable cue names (`recoverCueNames`) into canonical `<|NAME body|>` specials: `[ACT happy]`, `<ACT happy>`, `<|ACT happy>`, `<ACT happy|>`, and the swapped `|<ACT happy|>`, whose leading `|` belongs to the marker. `recovered-cue.ts` then decides whether a recovered cue is performed, stripped, or left as prose. A `|` before a `<` that starts no recoverable name stays text.
A reply that carried a marker and ends with `|>` directly after a character that is not whitespace, as in `<|ACT happy|>Good morning!|>`, loses that closer: the parser never passes it to speech. A `|>` after whitespace or before more text stays, so a pipe operator in a code sample is not removed.

A stored generation transcript holds each reply as the model wrote it. When the transcript returns to a provider as history, over Chat Completions, Messages, or Responses, the runtime sends a copy in which `canonicalizeTurnCues` gives every near-miss cue that the runtime recovered, such as `[ACT happy]`, its canonical `<|ACT happy|>` form. It leaves out near-miss markup that the runtime stripped, and a closer that the parser dropped at the end of the reply.
A model imitates its own earlier turns, so one malformed marker in the history returns in every later reply. `canonicalCueText` uses the marker parser and the recovered-cue rules of the live turn, so the history states what the runtime did. Prose such as `[Act 2]` and a near-miss cue inside a reasoning tag stay as written.
A reply without a recovered or stripped cue is sent byte for byte, and a rewritten reply has the same text on every later request, so the prompt prefix stays cacheable. A chat stored before this rule sends its recovered cues in canonical form from its next request on, which changes that prefix once.
Only the copy changes. The stored message, the chat bubble, and exports keep the model's text. Text with Responses citations and legacy `providerTranscript` messages are sent as written.

After all SDK steps settle, `onGeneratedTurn` receives the new `AssistantTurn`. Each round records its model call, tool invocations, and native continuation data. The model call has the provider, the context window, the usage, and the finish reason. SDK input snapshots define round boundaries; message roles do not define runtime rounds.

The generated turn contains settled rounds. It is stored under the existing `generationTranscript` history key. A step-limited turn keeps `stopReason: { type: 'step-limit', maxSteps, completedSteps }`. Its provider projection adds `goalState: 'not-verified'`. Continuation does not treat the checkpoint as a completed task. Live deltas still use the existing stream event contract. An interrupted execution does not store a generated turn. If it produced visible output, local Chat history preserves that output with `interrupted: true` so the user can read and retry it.

A stored assistant message has `createdAt` from when it started and `completedAt` from when it stopped receiving output, at its end or at its interruption. Windows that do not run the generation use `completedAt`, for example to time how long a reply shows.

The adapter preserves SDK continuation data without parsing nested provider fields through local schemas. It checks the outer array before replay. Its scope contains provider identity, endpoint, model, and conversation. Credentials and request headers do not change this scope. A protocol or scope change projects round content. Unknown native content records a projection issue without removing the original payload or other readable items. Cross-protocol projection reports that issue instead of silently omitting content. A local tool-result edit invalidates native data for that round and later rounds that used the old result. Cancelled or failed generations do not commit a generated turn. A step-limited generation commits its settled checkpoint with `AssistantTurn.status: 'completed'` and a separate `stopReason`. Tool executions within that turn can still report failure.

Local history preserves complete turns and visible output from interrupted turns. Interrupted records stay on the device because the cloud wire format cannot preserve their incomplete state. Cloud chat sync currently transfers completed text and does not restore native continuation on another device.

## Responses API

A provider resolves a discriminated `GenerationRequest` before context projection. The adapter owns its wire format and SDK event conversion. The adapter uses `responses` of `@xsai/text-responses` with `store: false`. Its tool loop stops when the model answers without a tool call.

The current Responses adapter supports text, images, file data or URLs, refusals, and function calls. It rejects audio input and provider file IDs. It supports provider-executed web search alongside local function tools. Search records remain in native continuation. Citation events and portable text retain source URLs and offsets. Incomplete responses and EOF before a terminal event fail the generation. Session cancellation aborts the active provider request.

Realtime transport is not implemented. A future session adapter can project the same context, but must define continuous input, interruption, and session ownership separately.

## Host send options

`ChatOrchestratorSendOptions` carries what the host decides for one send:

- `scene` marks a reply to an external scene, for example a Discord channel. It never speaks.
- `background` marks work beside the conversation, for example a recipe task. It never speaks.
- `notice` sends text that is not owner speech, for example a finished task. History stores it with `notice`, and requests mark it with its source. The reply carries `proactive`.
- `invoked` stores the recipes that the owner started with `/` and a code word with the owner's message. Later requests project them after that message.

The stream context carries `speaks`. Only a send that is neither `background` nor `scene` speaks.

## Identity

With `getSystemPrompt`, each run reads the identity of its own session when it starts. Stored system messages are skipped.

## Recipes

A recipe has `instructions` steps. `usableRecipes` keeps enabled and approved recipes.
`commandOf` reads the code word at the start of a text, and `commandRecipesOf` finds the recipes whose code word a message starts with. `commandRecipeOf` picks one of them: the only one, or the one whose name follows a shared code word. `leadingNameOf` reads that name with the boundary of a code word, so the host, the `/` menu, and the composer agree. `commandWordOf` writes a code word in its standard form, `/` and letters, numbers, `-`, or `_`. `isStartableRecipe` tells whether a conversation can start a recipe, and `calledRecipeOf` finds the recipe that a tool call names by its id. `invocationsOf` reads the recipes that a stored message invoked. `isBackgroundRecipe` tells whether a recipe runs in its own session.
A decision recipe has a `decision` instead of steps. `decisionOptions` numbers its answers, and `judgeDecision` returns the action of the answer that the model picked.

## Verify

```sh
pnpm -F @proj-airi/core-agent typecheck
pnpm -F @proj-airi/core-agent exec vitest run src/runtime src/messages src/agents/spark-notify
```

Evaluations run with `pnpm -F @proj-airi/core-agent eval:run` and require `OPENROUTER_API_KEY`.

## Recorded provider replies

`src/runtime/recorded-streams.test.ts` replays replies that providers really sent through the `fetch` of a generation request, and checks the turn that the runtime makes of them: text, streamed thinking, tool calls, finish reason, and usage. Use it when a change touches the code that reads a provider's stream, such as an xsAI upgrade. A difference in a replay is a change in what the user gets from that provider.

Each file in `fixtures/provider-streams/` holds the HTTP exchanges of one turn, in order. `response.body` is the provider's body, split after each blank line. `request` shows what AIRI asked and is not checked.

| File | Provider and model | Covers |
| --- | --- | --- |
| `ollama-tool-call.json` | Ollama 0.40.16, `qwen3.5:4b`, low reasoning effort | Thinking in `reasoning`, a tool call in one chunk, usage in a last chunk without choices |
| `ollama-output-limit.json` | Ollama 0.40.16, `qwen3.5:4b`, no reasoning | A reply cut by `max_tokens`, with finish reason `length` |
| `opencode-go-tool-call.json` | OpenCode Go, `glm-5.3-flash` | A tool call whose name and arguments arrive in separate chunks, the last piece with the finish reason |
| `anthropic-messages-tool-call.json` | Claude Messages API, `claude-haiku-5-5` | Native events: pings, tool arguments as pieces of JSON, usage in `message_start` and `message_delta` |

To record a file again, name it in `AIRI_RECORD_PROVIDER_STREAM` and run its test. The test then sends the same turn to the provider, writes the file when the turn is complete, and checks the new reply against the old expectations:

```sh
AIRI_RECORD_PROVIDER_STREAM=ollama-tool-call.json pnpm -F @proj-airi/core-agent exec vitest run src/runtime/recorded-streams.test.ts -t Ollama
```

- Ollama needs the model installed and no key. OpenCode Go reads `OPENCODE_GO_API_KEY`, and Claude reads `ANTHROPIC_API_KEY`.
- A model words its reply differently each time, so the test fails after a recording. Read the new file, then change the expected text and usage to match it. A small local model sometimes thinks for thousands of tokens or skips the tool; record again until the turn has the tool call.
- Before you commit, replace the ids that a cloud provider assigned (`msg_...`, `toolu_...`, `chatcmpl-...`) with values such as `msg_example1`, the same value at each place it appears. The recorder keeps no header except the content type. Follow the private data rules of the root `AGENTS.md`.
- Run the test again without the variable.

## Type boundaries

Turn types constrain their content. User and system turns cannot contain execution rounds. Only assistant rounds own tool invocations.
Files have exactly one source. SDK output and restored continuation enter through protocol boundaries.
The public stream event union has no `any` branch. Protocol adapters translate SDK events into this contract.
The scheduler commits a generated turn only after transport, local tools, and event consumers complete.
Source links remain separate from speech text and survive local history persistence.

## Chat stickers

A host can supply `stickers` in the send options. Each entry has an `id` and a model-facing `description`. Hosts include image names and emotion tags in that description.
The queue copies the catalog when the request is submitted, alongside its provider identity.
Concurrent sessions and queued sends retain their own catalog. The host renders the marker instructions into the system prompt that its `resolveStep` returns; the runtime uses the catalog only to accept markers.
An absent or empty catalog disables sticker output.

The existing marker parser accepts `<|STICKER id|>` across stream chunks.
The runtime stores at most one known ID as a `ChatSlicesSticker` per reply.
Unknown IDs are ignored. Sticker markers never reach literal speech or special-token hooks.
Other special markers retain their existing behavior. A reply can contain text, a sticker, or both.
The host renderer resolves the ID to local artwork. The core has no image assets, URLs, storage, or model dependencies.

## Unprompted turns

A host can start a turn without user input by passing `origin: 'unprompted'` and a `trigger` (`{ topicKey, text, kind? }`) in the send options. The optional `kind` names the reason that the host reached out for. The runtime stores it on the trigger message and passes it through unchanged, so hosts can label the cue in history. In AIRI, the stage's situation gate, widget reaction requests, and touch reactions start these turns.
The trigger message reaches the provider as the trailing user turn, so runtime context attaches to it. The runtime commits the trigger only when the reply is decided as spoken, at its first non-whitespace literal.
Until then, it buffers literal and special hooks and publishes no assistant message.

The model declines with the decline marker. The host supplies it with the recoverable cue names in the required `stage` dependency (`{ declineMarker, recoverCueNames }`; AIRI passes `STAGE_RUNTIME_CONFIG` from `@proj-airi/stage-shared/stage-contract`), and a send's `declineMarker` option overrides it. A host lists the name of its decline marker among the recoverable names, as AIRI lists `SILENT`: an angle-bracket near-miss such as `|<SILENT|>` is then consumed like the marker. Left as text, `<SILENT|>` reads as a tag to the response categorizer, which holds the speech after it until the reply ends and hides the markers in it. A marker before any speech, or a reply without visible speech, declines the turn:

- Nothing is committed, and no user-message, assistant-message, or turn-complete hook runs.
- `emitStreamEndHooks` runs, so hosts can close an empty speech response.
- `onTurnDeclined` receives the session, turn, and trigger, and `onSendSettled` reports the status `declined`.
- The runtime stops the provider request at once. The stop is not reported as a cancellation or an error.

A decline marker that arrives after speech started is removed from the content and the hooks.
An unprompted turn carries only the host's `unpromptedTools`, which must have no effects. The Responses adapter adds no hosted `web_search`, and `origin` in `StreamOptions` tells the host to send no built-in tools.
The stream context names the stored reply in `assistantMessageId` from the first hook, so another window can key its view of the stream like the stored reply. It reports `origin` and the turn's `cueStats` (`act`, `recovered`, `rejected`, `origin`, `declined`, `silent`, `wordless`, `breaks`, and `breaksIgnored`) before the stream-end hooks.
For an unprompted turn, `accepted` resolves when the trigger is committed or when the turn is declined, so it does not prove persistence.
A user turn treats the decline marker as described in [Wordless and silent user turns](#wordless-and-silent-user-turns).

```ts
const { done } = runtime.submit(
  '(A quiet moment. Nobody said anything. What is on your mind right now: Notepad (other) for about 30 min)',
  {
    ...sendOptions,
    origin: 'unprompted',
    trigger: { topicKey: 'activity:notepad:tier:1', text: 'Notepad (other) for about 30 min', kind: 'long-session' },
  },
  sessionId,
)
await done
```

Use unprompted turns when the host has decided that a moment exists and wants the model to decide whether to speak.
Do not use them for messages that the user wrote. Do not add a plugin-protocol input event for them: `origin` is a local runtime field.
The optional `trigger.kind` lets a host identify why it reached out, such as a thread, ritual, or eligible screen event.
The [unprompted reach-out cadence ADR](../../docs/ai/adr/2026-10-29-unprompted-reach-out-cadence.md) records the stage design.

## Wordless and silent user turns

The decline marker is control data on every origin. On a user turn, the runtime consumes it: no hook receives it, and neither the content, the stored speech, nor the assistant-end text contains it.
A marker counts only in visible speech before the first spoken text. A marker inside reasoning or after speech started is removed and changes nothing else.
When such a reply ends without visible text, the turn is answered without words:

- With at least one ACT, the reply is wordless. The ACT hooks run as usual, so the stage performs the cues, and no literal reaches speech.
- Without an ACT, the reply is silent.

Both store one assistant message with `content: ''`, the usual slices and tool results (empty for a plain reply), and `wordless: { cues }`, so the user's message does not look unanswered.
`cues` holds one `{ emotion?, gesture?, action? }` entry per ACT, in order, and is empty for a silent reply. The message has no generation transcript, because that transcript would carry the marker.
Later requests send the message to the provider as its cue text: one `<|ACT {...}|>` per cue that has a field, then the decline marker, for example `<|ACT {"emotion":"happy"}|><|SILENT|>`. ACT markers alone are not a wordless reply, so the marker stays part of that text.
The stream-end, assistant-end, assistant-message, and turn-complete hooks run as for a spoken reply, and `cueStats.silent` or `cueStats.wordless` reports the outcome.
Plugins therefore no longer receive the marker as a special on user turns. Unprompted turns keep their decline semantics unchanged.

## Break slices

`<|BREAK|>` (1 s) and `<|BREAK n|>` (`n` seconds, clamped to 0.3-3.0 by `tokenBreak` from `@proj-airi/pipelines-audio`) split one reply into at most three bubbles. The reply stays one assistant message.
A well-formed BREAK in visible speech follows these rules on every origin:

- A break before the first text slice is ignored.
- An accepted break waits for the next visible text. Then it adds a `{ type: 'break', seconds }` slice and `\n\n` to the content, and the token-special hooks receive it before that text. Whitespace between the break and that text is dropped.
- Adjacent breaks merge into one, which keeps the larger `seconds`.
- At most two breaks are accepted. A later one is ignored, and a space keeps the texts on both sides apart.
- A break that no visible text follows is dropped, so a trailing break adds nothing.

`cueStats.breaks` counts the stored break slices. `cueStats.breaksIgnored` counts the leading, over-limit, and trailing breaks. Merged breaks count in neither.
A malformed BREAK, such as `<|BREAK x|>`, and a BREAK inside reasoning stay ordinary specials. `replayReply` runs the same runtime, so replays follow these rules.

## VoiceController

The implemented coordinator is `VoiceController`. It composes audio primitives with transcription, trusted plugins, submission, and named response interruption.
Use it for conversation lifecycles. Use pipelines-audio directly for an independent recording attachment.
Browser resources stay in audio adapters. Character selection and persistence stay in application adapters.

```text
src/voice/
├── index.ts         # The public voice API. Import from the package root, not from these files.
├── controller.ts    # VoiceController and its options
├── interruption.ts  # Interruption receipts and the durable interruption event
├── turn.ts          # TurnRef and turnKey
├── input/           # One speech input: admission, capture, transcript, end detection, submission
├── output/          # VoiceResponse and ordered SpeechStream producers
├── plugins/         # Trusted plugin types, installation, and per-input watchers and finalization stages
└── policy/          # Voice events, input revisions, the rule engine, and first-party rules
```

`input/` and `output/` do not import `controller.ts`. `plugins/` reads input types but never the controller.

```ts
const voice = new VoiceController({
  audio,
  transcriber: ({ inputId, sessionId }) => hearingFor(sessionId, inputId),
  submit: (input, signal) => saveDraftOrSubmit(input, signal),
  speech: turn => speechOutputFor(turn),
  recordInterruption: event => agent.receiveInterruption(event),
})

const input = voice.beginInput({
  sessionId,
  interruptTurns: [currentTurn],
  start: { kind: 'after-silence' },
})

// The release control calls end. Provider final output and finalization stages can then finish.
const result = await input.end()
```

- `SpeechInputAttempt` exists during playback fade and until the source delivers audio, which includes microphone permission.
- `SpeechInput` exists after capture admission. It holds the transcript document: raw text, corrected text, and speaker evidence.
- `end()` completes recording. `cancel(reason)` rejects later publication from the attempt.
- `interrupt({ turns, cause })` targets named responses and reports silence separately from agent delivery.
- The notification receiver deduplicates by event ID. Its acknowledgment means durable receipt, without another user message or response.
- `audio` is a shared `AudioInput`. Attempts and plugins subscribe to it. The controller never closes it.
- `replaceAudio(input)` cancels active attempts and moves plugin observations to the new input.
- A transcriber receives continuous PCM. An adapter that needs a file or a MediaStream converts the PCM itself.
- After `end()`, the provider must close its transcript within `transcriptionTimeoutMs` (30 s by default). Otherwise the input fails at the `transcription` stage.

### Trusted plugins

A plugin gets one `onXxx` hook for each stage of a turn, and the audio of both sides for its whole life:

| API | Runs |
| --- | --- |
| `onInput(install)` | Once for each accepted speech input. It gives `watch` and `finalize`. |
| `onOutput(install)` | Once for each response that speaks. It gives the speech events of that response. |
| `input.observe(window, run)` | For the life of the plugin, on windows of the microphone. |
| `output.observe(window, run)` | For the life of the plugin, on windows of the played speech. |
| `output.connect(node)` | For the life of the plugin, connects a graph node of the platform to the played speech. |

A replaced microphone (`replaceAudio`) or playback (`replacePlayback`) moves the observations and the connections to it.

A speech input has two phases, and a plugin can take part in both.

- While the provider transcribes, the document changes. `watch` runs work for the newest document only, like a language server analysis. A newer key aborts the active run.
- After the provider ends, the text is complete. `finalize` stages run one after another, in plugin installation order. Each stage sees the corrections of earlier stages. Then the host receives the submission.

Use `watch` for speculative work that a stage reuses, so the stage does not wait for a model after the speaker stops.

```ts
voice.use({
  name: 'memory',
  setup(plugin) {
    plugin.onInput((input) => {
      let speculation: { text: string, matches: Promise<Match[]> } | undefined

      input.watch((document, signal) => {
        const text = document.raw.text
        speculation = { text, matches: memory.search({ text, signal }) }
      }, { key: document => document.raw.text, debounceMs: 600 })

      input.finalize(async (ctx) => {
        const text = ctx.document.corrected.text
        const matches = speculation?.text === text ? speculation.matches : memory.search({ text, signal: ctx.signal })
        ctx.attach('matches', await matches)
      }, { timeoutMs: 3000 })
    })
  },
})
```

- `watch` takes a `key`. A document with an equal key keeps the active run. For example, a provider that marks a segment final without new text does not restart the work.
- A stage writes with `ctx.patch(edits)` and `ctx.attach(key, value)`. Writes after the stage ends or times out are rejected.
- A failed stage is reported through `onError` with the stage `finalize`. The next stage still runs. A timeout skips the stage without an error.
- Plugin corrections apply only during finalization. During capture, only a user correction through `correctInput` changes the corrected text.
- `onInput` can be asynchronous. Finalization waits for pending installs.
- `input.control` gives input commands, such as `end`, to a plugin with the `input-control` grant.

VAD, PTT, wake words, speaker models, turn detection, memory search, and rewrite models remain external policy or adapters.
Plugins receive source-tagged windows and scoped controls. They do not receive unrestricted controller access.
Plugins are trusted in-process code. Grants authorize control commands. They are not a sandbox.
Automatic patches use raw word or sentence coordinates and preserve raw history.

### Events and rules

`VoiceController.events` is an eventa context. It carries input lifecycle events (`inputBegunEvent` to
`inputSettledEvent`) and signals, which any plugin can define with `defineEventa`. Projections, such as UI state and
traces, subscribe to it.

Rules decide when an input begins, ends, or is cancelled. A rule is a reducer over voice events. It has no timers and
no side effects, so a test feeds events and checks the commands. A plugin adds rules with `scope.rule(rule)`, emits
signals with `scope.emit(eventa, body)`, and reads them with `scope.on(eventa, listener)`.

```ts
voice.use({
  name: 'voice-activity',
  setup(scope) {
    scope.rule(createSpeechActivityRule({ target: () => ({ sessionId, interruptTurns: [] }) }))
    scope.input.observe({ windowMs: 32, hopMs: 32, scheduling: 'ordered' }, async ({ window, signal }) => {
      const score = await vad.score(window, signal)
      scope.emit(speechActivitySignal, { range: window.range, durationMs: 32, score, discontinuity: window.discontinuity, accepted: true })
    })
    return undefined
  },
}, { grants: ['input-control', 'cancel-input'] })
```

- The engine imposes one event order. An event that a rule emits joins the end of the queue.
- A slow signal returns the input revisions that it read as `readAt`. `context.isCurrent(inputId, readAt)` tells a
  rule whether the result is still current. A revision counts content changes, so the same text in a new provider
  revision keeps a judgement current.
- A rule command runs only with the grant of the plugin that added the rule. For one input, the first `seal` or
  `cancel` wins.
- First-party rules: `createSpeechActivityRule` (VAD begin, silence limit, minimum speech), `createPauseRule`
  (emits `paused`), and `createEndJudgementRule` (seals on a current `complete` judgement).

### Output plugins

`onOutput` runs once for each response that opens. The scope gives the turn, a signal that aborts when the response
closes, the controls of the plugin grants, and these events in order:

| Event | When |
| --- | --- |
| `tts-request` | Synthesis of one text segment starts. It carries `segmentId`, the text, and the chunker `reason`. |
| `tts-result` | Synthesis ends with `audio`, `no-audio`, `cancelled`, or `failed`. |
| `playback-start` | The first audio of the segment is scheduled. |
| `playback-end` | The segment ends, stops, or fails. A stop carries its reason. |
| `token-special` | Playback reaches a special token, for example an expression marker. |

`segmentId` joins the synthesis and the playback of one segment. A streaming provider has no segments: its stream is
one `tts-request`, and each audio part plays with its own ID.

```ts
const voice = new VoiceController<AudioNode>({ playback, speech: turn => speechOutputFor(turn) })

voice.use({
  name: 'speech-level',
  setup(scope) {
    scope.onOutput((output) => {
      output.on('playback-start', () => startMeter())
      output.onDispose(() => stopMeter())
    })
    return undefined
  },
})

// A lip sync worklet hears the played speech after the clip fades and before the user volume.
const lipSync: VoicePlugin<AudioNode> = { name: 'lip-sync', setup(scope) {
  scope.output.connect?.(lipSyncNode)
  return undefined
} }
```

`TNode` is the node type of the platform audio graph. A plugin that needs no graph is a `VoicePlugin`, which installs
on every host. A `VoicePlugin<AudioNode>` installs only on a host whose playback is a Web Audio graph.

### Output without voice input

```ts
const voice = new VoiceController({ speech: turn => speechOutputFor(turn) })
const response = voice.openResponse({ sessionId, turnId })
const acknowledgment = response.openSpeech({ purpose: 'acknowledgment' })
const answer = response.openSpeech({ purpose: 'answer' })

await acknowledgment.write('Let me check.')
acknowledgment.end()
await answer.write(answerText)
answer.end()
await response.finish()
```

Producers can synthesize concurrently. Playback follows their reservation order.
A producer streams its text to TTS by segments. `MarkdownSegmenter` ends a segment after a sentence or a line, only where no formula, code, link, emphasis, or table is open. Then `toSpeechText` reads the segment and removes markdown that has no sound, for example emphasis delimiters, link URLs, and code blocks.
So an answer starts to speak after its first sentence, and a formula that later writes complete is still read as one formula.
Symbols that markdown keeps as text, for example `2 * 3` and `x ~= 3`, stay in the speech text.
TeX formulas, `\ce{}` chemistry, units, and dollar prices are read as words of the sentence language: Chinese, English, Japanese, or Korean.
Tokens such as web addresses and file paths are read as words, in prose, inline code, and link text. For example `https://home.example.com` reads as `https home 点 example 点 com` in Chinese, and `./src/index.ts` as `dot slash src slash index dot ts` in English. Other languages use the English words. Each kind of token has a reader. A token that no reader recognizes stays as written. To add a reading, pass `tokenSpeechPreprocessor({ readers: [myReader, ...defaultTokenReaders()] })`.
Obsidian links read as the text that Obsidian shows. `[[Note|Alias]]` reads `Alias`, `[[Note#Heading]]` reads `Note Heading`, and `![[shot.png]]` reads the word for an image, audio, video, or PDF file. An image without alternative text also reads as an image.
The rules are in [`@proj-airi/speech-transformer-math`](../speech-transformer-math) and [`@proj-airi/speech-transformer-chem`](../speech-transformer-chem), see [the ADR](../../docs/ai/adr/2026-10-20-speech-text-preprocessor.md).
`mathSpeech` is the instance that AIRI uses: the built-in locale packs, with chemistry.

`toMathJson(tex)` returns the MathJSON of a formula without reading it, for tools that inspect formulas.
`options.language` is the BCP 47 code of the voice. The words around a formula or a price select its language first.

`toSpeechText` is a host of preprocessor plugins. The default plugins are `tokenSpeechPreprocessor`, `moneySpeechPreprocessor`, and `mathSpeechPreprocessor`, in that order.
A plugin can have three hooks: `prepare` rewrites the markdown, `formula` reads one formula, and `prose` rewrites a run of text.
To add a reading, pass `preprocessors: [myPlugin, ...defaultSpeechPreprocessors()]`.

```ts
const spoken = toSpeechText(markdown, {
  preprocessors: [
    { name: 'brand', prose: text => text.replaceAll('AIRI', 'ai ree') },
    ...defaultSpeechPreprocessors(),
  ],
})
```

The words of each language are in a locale pack of `@proj-airi/speech-transformer-math`.
To add a language or change one, call `mathSpeech.register(pack)`. A language without a pack reads in English.
Special tokens and flushes keep their position relative to the text.
Cancelling an acknowledgment releases its place without reporting a user interruption.
Whole-turn interruption aborts generation, synthesis, queued audio, and playback for that response.

## Experimental task-scoped Compact (core API only)

Stage does not use this adapter; existing sessions and Compact settings are unchanged.
`TaskScopedCompact` is for callers that **already know the current task**. One foreground agent selects one task in a session; the two lines are the foreground request and the existing background summarizer, not two agents. Task grouping and background scheduling are independent. A new adapter has no selected task, and its summary mode is `off`.

- The host supplies an authoritative `TaskCompactJournal`: a namespaced project and session, a non-reusable session generation, explicitly bound tasks with their **live** evidence revisions, and strictly ordered, task-tagged whole turns. A revision must cover the actual checkout/branch/object and evidence generation relevant to that task, not a title or an old observed hash. Normalize journal rows as JSON data in a stable property order.
- Only system/developer policy may be shared (`taskId: null`). Owner goals, task-local context (including decisions and unanswered questions), and exact tool receipts come from that task's current rows. This adapter neither extracts these facts nor guesses a task for untagged/mixed turns. Host authorization, tools, pending effects and execution stay outside the adapter.
- `select(id)` changes the active working set. `prepare(resolvedCompactRequest, signal?)` projects its complete turns through `ConversationCompact`. A switch aborts the outgoing logical summary job. Only the selected task can apply its immutable-prefix summary at a later request boundary. At most two in-memory compactor caches are retained. Changed foreground inputs during asynchronous measurement require a fresh prepare; a valid background prefix can still merge with an appended tail.
- A pending tool result anywhere in this session or an unsettled host boundary blocks projection. The caller still owns the gap between a returned projection and dispatch. The optional exact token measurement rejects this adapter's oversized returned input rather than dropping receipts; without a trustworthy count this is not a context-window guarantee.
- `await exportHandoff()` yields a **v1 pointer**, not portable Markdown or a saved model prompt. Persist it atomically in a trusted host store. It binds project/session/generation/task/evidence revision, the last visible sequence, and SHA-256 of the visible shared and task prefix. It contains no summary, authority, call parameters, result, or execution state. A fresh adapter can `await restore(expectedTaskId, bytes)` and `prepare(...)`; it re-reads raw records, including the live tail. Missing/replaced records or a changed binding reject restoration. Hashes catch accidental mismatches, not malicious replacement of both host data and handoff.
- After restart the first projection may be longer: summaries are deliberately disposable. The raw journal and live evidence have to be accessible; this is not standalone cross-session memory. The proof currently scans the journal; no token, latency or storage benefit is claimed.

A later Stage adapter needs to attach task identities at ingestion, bind them to user/character/session plus the actual workspace, tag new settled rounds before every provider request, store the pointer separately, and re-check the live selection at dispatch. Do not reinterpret a session's background-job `task` field, authorize from a summary, or enable this over unlabelled legacy history.

The wire tests cover fresh portable records over Chat Completions and Responses. They do not establish isolation for opaque native continuations originally generated from mixed-task prompts. A real host must bind their provenance to the same task and provider, or withhold such histories rather than relabel them.

`ChatOrchestratorRuntime` accepts an optional `contextScope` from its host. It reads only the scoped history and omits shared runtime context.
The host records saved turns and owns the session and provider binding. Before dispatch, core checks the live binding and the payload.
Task-scoped Responses sends portable input without stored continuations or provider-managed tools. Stage does not call this contract.
