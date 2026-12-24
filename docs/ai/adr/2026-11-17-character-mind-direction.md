# Character mind: the target design for autonomy, body, prompt, and state

Date: 2026-11-17
Status: accepted; implemented under Natural by the slices of the [character mind roadmap](../context/character-mind-roadmap.md). Current rules: [Autonomous behavior](../context/autonomous-behavior.md), [Body ownership](../context/body-ownership.md), [LLM prompt](../context/llm-prompt.md), and [State persistence](../context/state-persistence.md). The open question "Renderers without Natural" is answered for VRM: on the desktop stage it is a performer that declares posture and body (2026-12-18, PR 388, issue 373) and gaze (2026-12-18, PR 412). Spine and tachie declare nothing.

## Context

The four policy docs in `docs/ai/context/` describe the client as it is. Together they list nine autonomous-behavior overlaps, six body-ownership gaps, six prompt gaps, and more than twenty persisting stores outside the persistence rules. The overlaps fall into three kinds:

1. **Two writers on one channel.** Beat sync and Natural both write Live2D head angles. Emotion impulses, pokes, desktop reactions, idle acts, and chat cues each start a glance, and the latest one wins.
2. **One stimulus, several independent deciders.** One touch reaches five deciders with five cooldowns. One return of the user reaches four.
3. **Independent clocks.** The idle draw and the reach-out gate draw separate hazards. Each rendered stage runs its own Natural and its own mood doses.

Earlier refactors fixed overlaps one at a time. The [idle agency ADR](2026-11-12-idle-agency.md) folded three idle timers into Natural's one draw. Without a stated target, each later refactor would decide the shape again. This ADR states the target once. The rules live in the Target section of each policy doc.

## Decision

The owner made these decisions on 2026-11-17.

### One character mind

1. **One mind per character, in the leader window.** A [character mind](../context/glossary.md#character-mind) receives every [stimulus](../context/glossary.md#stimulus): touch, cursor notice, the user's return, music, desktop events, chat, and elapsed idle time. It emits [intents](../context/glossary.md#intent) on [channels](../context/glossary.md#channel). It runs on one clock. Mood, idle draws, refractories, and reach-out pacing exist once per character, not once per stage.
2. **The mind decides episodes; the performer runs frames.** The mind decides discrete episodes at event rate: start an idle act, glance at a target, react to a touch, fall asleep, groove to music, speak or stay silent. The per-stage [performer](../context/glossary.md#performer-target) owns continuous per-frame control: fixation, cursor tracking, springs, breath, lipsync, and blending. Noticing the cursor is a mind decision. Tracking it is the performer's.
3. **Voice is a channel.** The urge gate and the spoken reaction policy become the mind's voice policy, on the same clock as body episodes. The mind knows what the body is doing when it wants to speak. It can answer one touch with a body reaction or a spoken line, chosen together. Widget and plugin turns that make her speak are stimuli too. The voice policy decides their timing and may defer them, for example while the user types. She keeps the model's veto over them, as over every unprompted turn. The caller always receives the outcome: spoken, declined, cancelled, or failed (`ChatUnpromptedResult`). A turn not spoken before the caller's timeout (30 s for a widget reaction) is not spoken late: it becomes a notify in the situation, and she may raise it on her own. Only the user's own turns bypass the mind.
4. **Music is a stimulus.** One music detector feeds the mind. The mind starts a groove episode, and the performer realises it through Natural's head channel (and the MMD body). Under Natural, the separate beat-sync writer and its separate detector go away; beat sync stays as upstream ships it for the drivers in decision 7.

### Performers and renderers

5. **Renderer deciders react to intents and their own world only.** A renderer may keep deciders for choices only it can make, such as the MMD body director's stance, clip, and locomotion choices. They act on the mind's intents and on the renderer's own world (stage geometry, clip library, walking state). They never subscribe to raw stimuli such as touch, cursor, return, or chat.
6. **Capabilities are declared.** Each performer declares the episodes and gestures it can realise. The mind issues only declared ones. The prompt's `actions` segment offers the model only declared ones. A refusal is a reported event, never a silent drop.
   - **Expressions split the same way.** The mind decides the emotion, its strength, its hold, and the reason, and owns emotional habituation. Each performer maps that intent to its own model's assets: the picker, combos, moments, pastimes, and the user's mapping over its catalog. A performer seeds its pick from the intent's id, so two stages showing one model agree. It reports when a clip, a manual switch, or a missing asset masks or refuses the expression. An explicit request from the model for a named expression travels as an intent that names the entry.
7. **Natural is the only driver the mind drives.** Universal and MAGIC (Live2D) and classic (MMD) stay as upstream ships them. They receive no intents and declare no capabilities, so the mind's coordinated behavior applies only under Natural, and a model that Natural drives poorly can stay on its upstream driver. Under Natural, motions a model ships with become material the performer may use to realise an intent; they never compete with it.
8. **One owner per channel.** Under Natural, Natural owns posture. Anything else that wants posture, such as an expression's head tilt or a groove, is an input Natural composes as an offset with a declared weight. It is never a second writer.

### Interface of the mind

9. **Pure core, thin shell.** The core is a pure function, `step(state, stimuli, nowMs, rng) -> { state, intents }`, over plain serializable state. A thin class owns the clock, the random source, and persistence. It runs in the window that hosts the stage, which is the leader today, and calls the core in-process. A transport to other windows is added only when a second live stage exists; until then the core stays pure and its intents serializable, so one can be added. Tests drive the core with scripted stimuli and a seeded random source, with no Vue and no timers.
10. **Slow state is the per-card character state.** One mind per character means the existing per-card character-state record (IndexedDB, tier 4 of the persistence rules) is the mind's slow state. Only the leader reads and writes it. It holds mood, energy, learned temperament, relationship, and her own pacing memory: urge memory, when she last spoke, and her own-day weight. The limits that protect the user, the floor after any spoken line and the hourly cap, are per user across characters and stay in the user's gate state. The core applies decay for the time away on load. Fast state (running episodes, cooldowns under a minute) resets on launch. Sharing a card carries its profile only: the card as written, including its resting personality (`CharacterProfile.resting`). Mood, learned temperament, relationship, and pacing memory never leave the device in a share. A separate backup carries the whole record, so she can move to another machine. For sharing, this reverses the [layered character state ADR](2026-11-03-layered-character-state.md)'s decision that the state is included in card export; the backup keeps that decision's intent. "Delete all data" clears the record.

### Settings, prompt, and state

11. **Behavior settings belong to the character.** Settings about what she decides (idle activities, touch reactions, mood, held emotions, chattiness, quiet rules) live in one character-behavior document that the mind reads. Renderer settings pages hold only realisation settings (clip curation, stance clips, roam mode, cursor sensitivity).
12. **One composer for every character call.** Every LLM call that speaks or acts as the character goes through one composer with the same segments, caps, and memory source: the speaking character's. The paths (chat, unprompted, Spark Notify commands-only) differ only by declared request inputs, never by their own concatenation. A segment with no producer is deleted.
13. **One registry for persisted state.** Every piece of persisted client state is declared at one registration point with its tier, keys, and reset. A focused test fails when storage is written under a key that no registration owns. The existing gaps are migrated.

### Scope and order

14. **Upstream first.** The fork follows upstream and redesigns around what it ships. The mind and its performers sit beside upstream code: a slice changes an upstream file only where its plan names the file and the reason. Each slice starts after a sync, and its plan opens with what upstream has for that behavior. When upstream ships a feature the fork built, the fork moves to upstream's version or redesigns around it. The projects that the README's support scope keeps from upstream stay untouched.
15. **Order.** The planned upstream sync comes first. The first slice after it builds the mind's pure core with touch as its first stimulus. Later slices route return, idle, and voice through it.

## Consequences

- Each rendered stage becomes a view of one character. Touching either stage doses mood once, and both stages show the same idle act.
- Universal, MAGIC, and classic stay, but the mind does not drive them. Under those drivers she keeps today's separate deciders, and the overlaps this ADR closes stay open there.
- Building beside upstream code keeps syncs cheap, at the cost of adapters where upstream stores sit in the mind's path. A file that a slice changes is named in its plan, and that file's conflicts at sync are accepted (decision 14).
- Mood, relationship, and pacing memory on disk are personal data the fork owns. The registry (decision 13) and "Delete all data" must cover them from their first commit. A shared card leaves them out; only the backup carries them.
- Each performer keeps a catalog-aware picker, so per-model knowledge stays out of the mind. The price is a report channel from the performer back to the mind for masked and refused expressions.
- Each policy doc keeps two parts: current sections that describe the code, and a Target section. When a refactor lands, its rule moves from Target into the current sections, and its gap or overlap entry is removed.

## Open questions

- **Leadership hand-off**, only if a second stage exists. How the mind's state moves when the leader window closes and another window takes the lead. Today leadership is static: one launch builds one host window, and only that window leads (`resolveRendererWindowContext`).
- **Per-window stimuli**, only if a second stage exists. The cursor and touch are per stage. Which stage's stimulus the mind takes when two stages report at once. Today the settings preview has no conductor or touch, so only one stage reports.
- **The groove episode's shape on MMD.** Whether it is a Natural body offset, a clip, or both.
- **Renderers without Natural.** `Stage.vue` also mounts VRM (`stage-ui-three`), Spine, and tachie scenes, and the README keeps the Godot VRM stage as supported. None runs Natural. Whether each is a performer that declares only voice and expressions, or outside the mind's world, is decided with the VRM adapter (3D roadmap M5), together with the two questions above.

## Alternatives considered

- **Per-channel arbiters only.** Fixes two writers on one channel, but one touch still reaches five deciders. Rejected.
- **Per-stimulus interpreters only.** Fixes one stimulus with several deciders, but not glance or beat-sync fights on a channel. Rejected.
- **One mind per stage.** Today's behavior. Keeps double mood doses and unsynchronised idle acts across stages. Rejected.
- **Renderer deciders on raw stimuli.** Simpler, but the mind could not coordinate a touch or a return across voice, face, and body. Rejected.
- **Per-path prompt profiles.** Allows a deliberately lean commands-only prompt, but keeps the divergence the prompt gaps record. Rejected.
- **The target wins in client stage code.** Refactors would restructure upstream code wherever the target needs it and absorb the merge cost at every sync. Rejected (amended 2026-11-17): one person maintains the fork, and upstream's team ships features and fixes the fork wants.
- **Retire Universal, MAGIC, and classic.** One driver everywhere, but it deletes drivers that upstream still develops, such as MAGIC's cursor turning and Beat Sync on MAGIC poses. Rejected (amended 2026-11-17).
- **An eventa transport from the first slice.** It would fix the contract to the stages before a second stage exists to use it. Deferred until one does (amended 2026-11-17).
- **Nothing persists.** No personal state on disk, but she resets emotionally on every launch and reach-out pacing restarts. Rejected.
- **A separate leader-only store for the mind's slow state.** It would duplicate the per-card character-state record and need syncing with it. Rejected (amended 2026-11-17).
- **The mind picks the expression asset.** One decision for all stages, but the mind would need every model's catalog and would couple to renderer assets. Rejected.
- **Widget and plugin turns keep bypassing the gate.** They would stay a second, unpaced voice. Rejected.
- **Widget and plugin turns must be answered.** The caller gets a reply every time, but she could not decline, and nobody can make a person speak. Rejected (amended 2026-11-17).
- **A card export carries the whole state.** What the layered character state ADR decided. A shared card would hand over her relationship with the user. Rejected for sharing; kept as the backup (amended 2026-11-17).
- **All pacing per character.** Two characters would each have their own floor and hourly cap, so the user could hear twice as many openings. Rejected (amended 2026-11-17).
