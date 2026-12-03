# mmd-idle-variance - Work Plan

Status: draft for the owner's sign-off, 2026-11-30. Nothing is built.

## TL;DR (For humans)

**Goal.** Make the idle MMD character's body show more different things, and show them less predictably. Add self-touch (checking her nails, scratching her neck), stretches, held postures (arms crossed, hands behind her back) and small boredom habits. Each character should favour its own habits.

**What changes.**

- The idle pool grows from 15 kinds (7 of them whole-body) toward the catalogue's 40 or so, in slices that each add one capability. Clothing adaptors and adaptors outside idle are deferred.
- New acts are written as data (a phase table), not as another `switch` case, so adding one is cheap. Natural and the act layer share one seeded timing record per act.
- Held postures give slower variation, held for 20 to 120 s: hands clasped, a cocked hip, hands on hips, hands behind the back, and arms crossed last. A posture is a long act, so nothing else plays over it in this plan.
- A card value, `habits`, lets each character favour some families and get one or two signature acts. Genshin Impact gives each character two idle animations for this reason.
- New acts are generated, never played back from clips. Datasets and reference clips are used only to fit and diagnose them (the owner's ruling of 2026-11-26).

**What does not change.** The mind's idle policy still decides which act plays and when. The performer still plays it, and existing acts keep their code. Live2D gets nothing in this plan.

## 1. Evidence

### 1.1 What exists on `main`

- Drawn idle kinds (`motion-driver-natural/src/idle-schedule.ts`): head and gaze kinds `look-around`, `check-in`, `peer`, `zone-out`, `nod-off` and `sway`; `stretch` and `yawn`; and body kinds `sigh`, `shoulder-roll`, `shift-stance`, `clasp-hands`, `hair-touch`, `heel-rock` and `arm-swing`. Rest and doze are separate states.
- Architecture 4e designed two acts that were never built: hand inspect (act 5, which is the nail check in all but name) and wave (act 12). Their ids are still in `BodyActId` (`performance/contracts.ts`). Act 10, the peek at the chat, is close to the existing `peer` lean, which does not aim at the chat's position.
- An idle act's lifetime is owned in two places. Natural (`idle-activities.ts`) samples the order, sets the act's end in its kind switch, and reports start and end. The humanoid act layer (`acts.ts`) plays for that duration and clears at expiry. The schedule opens a draw only while no behaviour is `current`, and only in the `idle` and `watching` modes. The stack merges a single `armForm` request per tick for both sides.
- Each act is a hand-written `case` in `performance/acts.ts` that cites its sources. Arm targets are mostly data: `ARM_FORMS` in `performance/gesture-forms.ts` lists a hand shape, pronation, wrist flexion, swivel and a seed anchor (`chest`, `chin`, `front-low` or `tragion`). The tuck and the clasp have special solves in `reach.ts`.
- Hand shapes available: `relaxed`, `open`, `flat`, `point`, `cup`, `fist`, `thinking`, `comb` and `wrap`.
- Open gaps the roadmap records: the "6 distinct acts in ten minutes" bar has not been re-measured. While she stands there is no selectable held posture; only the clip-free rest holds one (it sometimes clasps her hands, `performance/rest.ts`). Nothing makes one character fidget differently from another.
- QA as it stands: the `idle-acts` lab report counts that some channel moved during each reported act. It does not check what moved, and it reads neither the eyes nor the fingers. It holds no per-act registry. Its own notes say that about half of correct runs miss "6 distinct kinds" by the draw alone. The `idle-drive` scenario is capped at 600 s, and quiet body idle settles after 120 s. Lab results inform tuning and never gate landing (`packages/lab-tools/AGENTS.md`, [Testing and QA](../../docs/ai/context/testing.md)).

### 1.2 External references

| # | Reference | What it shows | What we take |
| --- | --- | --- | --- |
| R1 | **Genshin Impact character idles**: every character has two unique idles, for example Xianyun cleaning her glasses or tinkering with a device ([Sportskeeda](https://sportskeeda.com/esports/genshin-impact-4-4-xianyun-gaming-idle-animations-combat-gameplay)) | Idles read as personality, not filler | Per-card `habits` and one or two signature acts per character (slice S6) |
| R2 | **Egges, Molet and Magnenat-Thalmann 2004, "Personalised real-time idle motion synthesis"** (PG 2004) | Generated idle in layers: small posture variations plus personal balance shifts. It avoids the repetition you get from a small clip set | Held postures (S5) and per-character weights (S6), generated rather than played back |
| R3 | **Ekman and Friesen 1969 adaptors**, and Streeck 2020, ["Self-touch as sociality"](https://tidsskrift.dk/socialinteraction/article/download/120854/169089?inline=1) | Self-adaptors (scratching, hair twirling, finger fidgeting) and object adaptors (clothing, glasses). They go with arousal and anxiety. Streeck reads self-touch as "things to do" for hands that are not gesturing | The taxonomy in section 2, the drive weights (tension raises self-touch). Adaptors while she listens or thinks are deferred (section 7) |
| R4 | **BABEL** ([CVPR 2021](https://openaccess.thecvf.com/content/CVPR2021/papers/Punnakkal_BABEL_Bodies_Action_and_Behavior_With_English_Labels_CVPR_2021_paper.pdf)): AMASS mocap labelled frame by frame, more than 250 action categories, including body-part interactions such as "scratch" and "touch face" | Real timing and amplitude of self-touch and stretches | Fit each new act's duration and size, the way acts already cite papers. Also the training set if a learned generator is ever tried (section 7) |
| R5 | **Production idle practice**: [AnimSchool, "Breathing life into idle animations"](https://blog.animschool.edu/2024/06/14/breathing-life-into-idle-animations) and the [MoCap Online idle guide](https://mocaponline.com/blogs/mocap-news/idle-animation-game-dev-guide) | 5 to 10 fidgets at minimum, one every 30 to 60 s, "macro variations that occur over three to six loops", never the same fidget twice in a row, asymmetric poses | Readings for the variety baseline (S0) and the case for held postures |
| R6 | **The Sims 4, a cautionary example**: players ask for idles such as "inspecting their nails" ([EA forums](https://answers.ea.com/t5/General-Discussion-Feedback/Feedback-The-Sims-4-is-Lacking-Details-in-Gameplay/m-p/8777283)). They also complain about idles that are too frequent or do not fit the character, such as random push-ups, and one mod exists only to make idles rarer ([Less Frequent Idles](https://www.curseforge.com/sims4/mods/less-frequent-idles)) | More kinds does not mean more often | Keep today's act rate. Variety comes from the pool, the variants and the postures, gated by drive and habits |
| R7 | **Desktop Mate** ([Steam](https://store.steampowered.com/app/3301060/Desktop_Mate/)): the closest product. Characters sit on windows and the taskbar, play peekaboo at the screen edge and follow the cursor | Desktop-aware idle | Out of scope here: it belongs to M4 (windows as terrain) |

Already on the NAS, for diagnosis and fitting only: `vpvp-wiki/packs/daily-set-v103` (朝の背伸び morning stretch, 腕を組む arms crossed, 振り向き looking back, ポンと手を打つ a clap of realisation, 立ったまま居眠り dozing while standing), and the Bandai Namco styles (active, elderly, exhausted, feminine, masculine, youthful) for a later style axis (section 7). Neither has nail checks or other self-touch, so R4 fills that gap.

### 1.3 Variety baseline (S0)

Lab readings of today's scheduled idle. Nothing gates on them.

- **Commit measured:** `9d2a313c1`, the commit before this plan's slices, run from a clean worktree of it. An earlier batch ran in the working checkout while other commits landed on it, so it was discarded and rerun; both batches read the same numbers.
- **Command, per rig and seed:** `pnpm qa:motion3d run --model <pmx> --scenario idle-drive --seconds 600 --seed <1|2|3> --out <dir>`. That is 8 rigs x 3 seeds = 24 runs, at most two at once. Run output is under `.temp/qa/idle-variance-s0/<rig>-s<seed>/` (the QA store); `analysis.json` there holds the per-run readings.
- **Rigs.** No document names "the eight reference rigs", so these 8 library rigs were picked for variety (two Chisas, bare and clothed arms, long and short skirts, a heavy Elysia): `WuWa_Chisa_v1.03` (QA rig), `WuWa_Chisa_Swimsuit`, `ZZZ_Ellen` (`艾莲.pmx`, without the weapon PMX), `ZZZ_Vivian_v2.3`, `WuWa_Aemeath_v1.05_Rigged`, `HI3_Elysia-Herrscher_v2.0_by-ShendiYu` (`爱莉希雅 3.0.pmx`), `ZZZ_Sunna_AfternoonTea` and `ZZZ_Alice_Swimsuit`.
- **Reading.** From each trace's `idle:<kind>:<start|end>` markers over the scored span (10 s to 610 s). Acts are the reported kinds except `sleep`, `about-to-speak` and `let-go`; an act counts when it starts inside the scored span. "Longest still stretch" is the longest time with no act running, counting the lead-in before the first act and the tail after the last. "Longest run before a repeat" is the most consecutive acts with no kind twice. S1's `hand-inspect` is weighted 0 in the draw until S2, so it cannot appear in this baseline. The `idle-acts` report was not run: it needs an `--acts off` companion of each run, and it judges whether the body moved during an act, not variety.

| Seed | Distinct kinds | Acts | Acts per min | Longest still stretch (s) | Longest run before a repeat | First act (s) | Share of acts per kind |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 6 | 11 | 1.1 | 108 | 6 | 35 | look-around, zone-out, check-in, shift-stance, sigh 2 each; hair-touch 1 |
| 2 | 5 | 10 | 1.0 | 229 | 5 | 86 | shift-stance 3, sigh 3, look-around 2, zone-out 1, yawn 1 |
| 3 | 6 | 8 | 0.8 | 126 | 5 | 91 | sigh 2, check-in 2; shoulder-roll, look-around, shift-stance, zone-out 1 each |
| All 24 runs: median (range) | 6 (5 to 6) | 10 (8 to 11) | 1.0 (0.8 to 1.1) | 126 (108 to 229) | 5 (5 to 6) | 86 (35 to 91) | sigh 24 %, shift-stance 21 %, look-around 17 %, zone-out 14 %, check-in 14 %, hair-touch, yawn, shoulder-roll 3 % each |

Every rig reads the same: the median and range per rig equal the overall ones, and the 8 rigs of one seed carry the same act sequence with the same times. The share of runs reaching 6 distinct kinds in their scored span is 16 of 24 (67 %): seeds 1 and 3 on every rig, seed 2 on none.

Findings. The schedule does not depend on the rig, so on these rigs the only variety is the seed's draw, and the plan's per-character `habits` (S6) start from no difference at all. About one act a minute fills only 45 to 59 s of the 600 s with acts (8 to 10 %), the acts last 1 to 15 s, and a still stretch of 108 to 229 s occurs in every run, mostly before the first act (35 to 91 s) or in a quiet spell later. Seven of the 15 drawable kinds (`stretch`, `arm-swing`, `clasp-hands`, `heel-rock`, `peer`, `nod-off`, `sway`) never started in 24 runs (the plan's own note says only ten kinds are drawable while she stands under this drive, so some of the seven may be out of the pool), and `sigh` plus `shift-stance` make up 45 % of acts, so the pool as it plays is closer to 8 kinds, led by two.

Scores prove direction, size relative to the recipe, release, and detectability above the rig's idle noise. They do not prove naturalness, which stays a visual review.

## 2. Motion catalogue

✓ means it exists. Under **Needs**, `none` means today's channels are enough, `anchor` means a new arm-form seed, `2-hand` means a two-hand contact solve, `posture` means the S5 layer, and `garment` means body-model garment surfaces. **Drive** says what raises its odds. Items marked *variant* are one entry in the phase table with seeded options.

### A. Self-touch: the hands on the body (R3 self-adaptors)

| Motion | Variants | Needs | Drive |
| --- | --- | --- | --- |
| Nail check, fingers curled | Palm toward her, fingers curled, gaze on the nails | anchor `face-front`, gaze on the hand | bored (solitude, low tension) |
| Nail check, hand flat | Back of the hand out, fingers straight, wrist tilted; sometimes a blow on the nails | anchor `face-front`, gaze on the hand | bored, warm |
| Hand inspect (4e act 5) | Turns the palm over, fans the fingers 80 ms apart | anchor `face-front` | bored |
| Finger fidget | The thumb rolls across the fingertips with the hand hanging | none | tense |
| Rub the hands together | Slow or brisk | 2-hand | tense, cold |
| Twiddle the thumbs | Over the clasp | 2-hand (clasp ✓) | bored |
| Wring the hands | — | 2-hand | tense, sad |
| Scratch the back of the neck | One hand at the nape | anchor `nape` | sheepish, tense |
| Rub the back of the head | — | anchor `occiput` | sheepish after a mistake |
| Scratch the cheek with one finger | — | anchor `cheek` | embarrassed |
| Rub an eye | Knuckle or fingertips | anchor `eye` | tired |
| Touch the chin | Idle use of `thinking-hand` ✓ | none | thinking |
| Tap the lips | Index finger | anchor `chin` ✓ | thinking |
| Hair tuck ✓ / hair twirl | The twirl circles the finger at the side lock | anchor `tragion` ✓ | warm, shy |
| Rub the upper arm / hug herself | One or both arms | 2-hand | sad, cold |
| Rub the wrist or forearm | — | 2-hand | tense |

### B. Clothing and object adaptors

| Motion | Needs | Drive |
| --- | --- | --- |
| Smooth the skirt or the shirt front | garment | before speaking, after a walk |
| Tug a cuff or a sleeve | 2-hand, garment | tense |
| Straighten the collar or the ribbon | anchor `collar` | before speaking |
| Brush off a shoulder | anchor `shoulder-other` | proud, playful |
| Glance at the wrist, as at a watch | 2-hand (forearm up, gaze on it) | user away for a long time |
| Adjust glasses | Rig capability (glasses bones); otherwise unreachable | — |

### C. Stretches and body upkeep (pandiculation family)

| Motion | Needs | Drive |
| --- | --- | --- |
| Overhead stretch ✓ | — | tired, after sleep |
| Side-bend stretch | none (stretch variant plus trunk roll) | tired |
| Interlaced push forward, palms out | 2-hand | tired, before activity |
| Arm across the chest (shoulder stretch) | 2-hand | tired, tense |
| Back arch, hands on the lower back | anchor `lower-back` | tired |
| Trunk twist, hands on the hips | anchor `hip` | restless |
| Neck tilt and neck roll | none (split out of the shoulder roll ✓) | tense |
| Shake out the hands / roll the wrists | none | tense, after typing-like hands |
| Ankle roll / heel twist | none (foot yaw and pitch) | restless |
| Yawn ✓, sigh ✓ | — | — |

### D. Weight and stance (R2 balance shifts)

| Motion | Needs | Drive |
| --- | --- | --- |
| Weight shift ✓, foot re-plant ✓, heel rock ✓ | — | — |
| Contrapposto hold, hip cocked | posture | relaxed, confident |
| Toe tap | none (foot pitch about the heel) | impatient; music |
| Toe scuff / foot twist on the ball | none | shy |
| Ankles crossed while standing | posture plus a foot-stage target; check feasibility | relaxed |
| Bounce on the heels | heel-rock variant | happy |

### E. Held postures (macro variation lasting minutes)

| Posture | Needs | Notes |
| --- | --- | --- |
| Arms crossed | posture, 2-hand, trunk collision | The hardest: the forearms cross the trunk volumes |
| Hands behind the back | posture, anchor `lower-back` | Hands hidden, so finger error is invisible |
| Hands on the hips (one or both) | posture, anchor `hip` | Confident or impatient |
| Hands clasped in front | posture (the clasp ✓ held) | Polite, listening |
| Holding her own elbow | posture, 2-hand | Shy |
| Hanging arms ✓ (default) | — | — |

### F. Attention and looking (gaze-led)

| Motion | Needs |
| --- | --- |
| Look around ✓, peer ✓, check-in ✓, zone-out ✓ | — |
| Peek at the chat (4e act 10) | covered by `peer` ✓, which leans but does not aim at the chat; not rebuilt |
| Look up at the ceiling | none |
| Look down at her outfit, turning a little | none |
| Look over her shoulder | none (trunk twist plus head) |
| Follow something that is not there (a fly) | none (the gaze follows a path) |

### G. Boredom and play

| Motion | Needs |
| --- | --- |
| Drum the fingers on the thigh | anchor `thigh` |
| Arm swing ✓, ending in a clap | 2-hand |
| Silent head bob or hum-sway | none |
| Turn in place, a small spin | the gait's in-place steps |
| Wave at the viewer (4e act 12) | anchor (4e point) |
| Peace sign or pose at the viewer | anchor; signature-act material |

### H. Tired and nervous

| Motion | Needs |
| --- | --- |
| Rub her eyes, nod-off ✓, slump | as above |
| Shake her head awake | none |
| Pat her cheeks awake | 2-hand to `cheek` |
| Bring a fingertip to her mouth (nervous) | anchor `chin` ✓ |

That is about 60 motions. Grouped into variants, they make about 40 drawn kinds. The catalogue is the full list. The slices build families A, C, D, E, F, G and H. Clothing adaptors (B, apart from the collar and the wrist glance) and the spin are deferred (section 7).

## 3. Design

### 3.1 Acts as phase tables (`motion-driver-humanoid/performance`)

Architecture 4e already defines an act as "a table of phases, each a set of channel targets or arm keys with a duration range". The code turned that into one hand-written `case` per act. New acts use the table form instead, read by one interpreter `case` in `acts.ts`:

```ts
interface ActScript {
  id: BodyIdleKind
  phases: readonly ActPhase[] // each with a duration range [min, max] in s
  variants?: readonly ActVariant[] // seeded choice: side, hand style, repeats, gaze or not
  settledOk: boolean // may play during rest (replaces the SETTLED_OUT entry)
  needs: readonly ActCapability[] // feeds the existing capability gate (`unreachable`)
}
interface ActPhase {
  arms?: { side: BodyGestureHand | 'drawn', form: BodyArmForm } // reached through BodyReach
  hand?: { shape: HandShape, digits?: 'fan' | 'roll' | 'drum' } // finger figures on top of a shape
  gaze?: 'hand' | 'chat' | 'up' | 'down' | 'shoulder' | 'path' | null
  trunk?: Partial<Record<'lowerPitch' | 'midPitch' | 'upperPitch' | 'roll' | 'yaw', number>> // degrees
  head?: { yaw?: number, pitch?: number, roll?: number }
  feet?: { pitch?: number, yaw?: number }
}
```

Existing acts keep their code. Arm swing, clasp and the re-plant have dynamics that a table does not express, so a migration would only add risk.

One timing record serves both ends. When Natural accepts an order for a scripted kind, it resolves the script once from the order's seed: the variant, each phase's duration, and the total. Natural takes its end from that total for its lifecycle and reports. The humanoid interpreter plays the same record, and the record carries its start in Natural's time. Today the act layer starts its own clock when it first sees the sequence (`acts.ts`), a tick or more after Natural accepted the order. The interpreter maps the record's start into its clock and plays from the elapsed position, so the last phase and the end report share one time origin. The motion, the end report and the cooldown then cannot drift apart. Each scripted kind is registered as a body-only kind (`IDLE_BODY_KINDS`), so it weighs 0 on a head-only host and Live2D does not change.

### 3.2 New arm anchors (`gesture-forms.ts`, `reach.ts`)

`ARM_FORMS`' seed union grows: `face-front`, `eye`, `cheek`, `nape`, `occiput`, `collar`, `shoulder-other`, `hip`, `lower-back`, `thigh` and `forearm-other`. Each anchor is sized from ANSUR II, as the hair tuck was, and solved against the body model's volumes. Anchors on the head and neck use the author's bodies until a fitted head lands (body model plan). `nape` and `occiput` reach behind the head, so they need the via-pose approach the hair touch already uses.

New arm forms: `nail-curl`, `nail-flat`, `inspect`, `nape-scratch`, `eye-rub`, `cheek-scratch`, `lip-tap`, `hip`, `back-hold`, `cross`, `elbow-hold`, `thigh-drum`, `wrist-look`, `push-stretch` and `cross-stretch`. Two-hand forms extend the special `clasp` solve to a general "hand A to a point on arm or hand B" contact.

### 3.3 Gaze on the hand

Nail checks, hand inspection and the wrist glance look at the hand, as 4e act 5 specified. They must not write the hand target straight into the act layer's `plan.gaze`. That plan is copied over Natural's chosen gaze, so it would override a higher-priority chat or cursor glance. It is also planned before this tick's arms are composed and corrected. Instead, the act requests and releases gaze through the arbiter's existing `idle-act` glance source (`motion-driver-natural/src/gaze.ts`). The arbiter's `glance` takes a fixed point, and calling it again restarts the saccade and renews the hold. So the plan adds one arbiter method that moves the target of the running `idle-act` glance. It keeps the hold's expiry and starts no new saccade; the eyes pursue the moving point. It does nothing once another glance has preempted the claim. While the claim holds, the act feeds it the previous tick's completed hand pose. A higher-priority glance wins as it does today, and the act plays on without the look.

### 3.4 Held postures

A posture is a long idle act: one arm and hip configuration held for 20 to 120 s, drawn lognormal. It is ordered by the mind's idle policy and played by the act layer like any other act. It holds `current` for its whole length, so no other act is drawn over it. This is the smallest design that fits today's one-`current` schedule and the stack's single `armForm`. Rules:

1. Anything that ends an act today ends the posture: speech, an emotion that requests arms, a reaction, a clip, a walk, or leaving `idle` or `watching`. It lets go through the existing release, and the arms go home on the gesture layer's path.
2. Settling does not release an act today: it only changes the eligible pool and the stance. A posture can last past the 120 s settle deadline, so the settle edge is fed into Natural's release for a posture, which then reports `ended` once. The mind can send a standing order and the settle in the same batch, and Natural releases before it takes queued orders, so Natural's admission check also reads the settled state and refuses a queued posture once she has settled.
3. A posture never comes back on its own. If she is still idle afterwards, the mind may draw it again like any other kind.
4. Contrapposto is the support target held off-centre, on the weight-shift machinery, not a new system.

Overlap, such as a nail check with the other hand on the hip, would need posture lifecycle reports and per-arm arbitration, including two-hand claims that win or lose together. It is deferred (section 7).

This is R2's macro layer and R5's "macro variations over three to six loops". It is likely the largest gain in perceived variety, because the silhouette changes for a minute or two, not seconds.

### 3.5 Drive and habits (`motion-driver-natural/idle-schedule.ts`, card)

- Each new kind gets a weight function over the existing drive (`energy`, `valence`, `tension`, `sleepiness` and `solitude`), following section 2's **Drive** column. Tension raises self-touch (R3), and solitude and low tension raise boredom kinds. The act rate (`meanGap`) stays unchanged (R6).
- A card value `habits` holds weights per family (A to H, plus postures) and up to two `signature` act ids that get a weight boost. It is a card value like `pep`: unset means today's weights and the new kinds at neutral odds.

### 3.6 Variance inside an act

Every act draws its side, its duration and size within the fitted range, its repetition count and a variant from the act's seed (CM9e already seeds these from the mind's order). Natural pairings are variants inside one act, not chained acts: a stretch that ends by shaking out the hands, a nail check that ends with a glance at the viewer, a yawn that ends with an eye rub. They add no draws. The draw rate while the schedule is open stays fixed, but longer acts and postures keep the schedule closed for longer, so observed starts per minute can fall; S0 and later runs report that cadence as a lab reading.

## 4. Slices

Each slice lands on its own branch with `pnpm verify`, the gating checks in section 5 and a review-backlog entry. None waits for the owner's eye (the review-backlog ruling).

| Slice | Scope | Done when (gating, deterministic) |
| --- | --- | --- |
| S0 | Variety baseline from the existing ten-minute scheduled runs (`idle-drive` at its 600 s cap), 8 reference rigs and several seeds: distinct kinds, repeat gaps and longest still stretch, as lab readings | Readings recorded in this plan. Nothing gates on them |
| S1 | `ActScript` interpreter with the shared timing record (3.1), the `face-front` anchor, and gaze on the hand through the `idle-act` claim (3.3). First act end to end: hand inspect, with nail-curled and nail-flat variants, registered as a body-only kind. Port nothing | `qa:motion3d diff` IDENTICAL on all scenarios with the new kind weighted 0. A cued run asserts the act starts and ends on its report, the hand reaches `face-front` within tolerance, and the gaze error to the hand stays under a bound while the claim holds and no higher glance runs |
| S2 | Anchors without a second hand: `eye`, `cheek`, `chin` variants, `thigh` and `hip`. Acts: eye rub, cheek scratch, lip tap, thigh drum, plus the "none" acts in C, D, F and H, except the peek at the chat (the existing `peer` covers it) | Reachability measured on the 32 library rigs, with unreachable kinds gated per rig. Per act, a cued run asserts start, end and its defining motion (anchor distance, or the channel it is named for) |
| S3 | Behind the head: `nape` and `occiput` through a via pose | As S2, plus a path-clearance measurement: no hand sample inside the head and neck bodies |
| S4 | General two-hand contact: rub hands, wring, twiddle thumbs, push and cross stretches, upper-arm rub, wrist glance and the clap ending | As S2, plus the act's named contact pair within tolerance during each contact phase (hand to hand for the rub, wring and thumbs; hand to upper arm or elbow for the rub and cross stretch), contact at the beat for the clap, gaze error to the wrist for the wrist glance, and no penetration on the 3 fixture rigs |
| S5 | Held postures (3.4), starting from the existing clasp reach held long and contrapposto. Hands on hips follows on S2's `hip`. Hands behind the back adds the `lower-back` anchor with its own approach and return. Arms crossed comes last (trunk collision). Each posture lands only after its contact and transition pass a rig-level check | A standing scenario that cues each posture and then speech, an emotion and a settle: the posture starts on its report, ends with exactly one `ended` report in each case, settling included, a posture ordered in the same batch as the settle is refused, and lets go within the act layer's existing exit |
| S6 | `habits` card value and signature acts (3.5) | With the card value unset the pool equals S1 to S5's. A unit test shows two cards' weights differ as set. Family shares across seeds are lab readings |

Fitting work runs alongside S1 to S4. Use BABEL "scratch", "touch face", "stretch" and similar segments from AMASS for durations and peak sizes, and record the source in each table entry, as acts cite papers today. Getting AMASS and BABEL needs an account registration that only you can do.

## 5. How it is judged

- Gating, deterministic: `pnpm verify`; `qa:motion3d diff` IDENTICAL wherever behaviour should not change (new weights at 0, card value unset); the cued per-act assertions listed per slice; reachability and collision on the library rigs. The existing `idle-acts` report only proves that something moved during a reported act, so it is not the per-act check.
- Lab readings, never gating: distinct kinds per 10 min, repeat gaps, posture share and family shares, compared with S0's baseline across seeds. The "6 kinds in 10 minutes" figure fails about half of correct runs by the draw alone, so it can only be compared, not passed.
- Feel, not gating: each slice adds a backlog item with side-by-side renders (`lab:motion3d clip --compare`), the commit range and seeds.

## 6. Decisions (defaults applied; you can veto)

1. New acts use the phase-table form, and existing acts are not migrated.
2. New kinds join every card's pool at neutral odds. Default output therefore changes from S2 on, unlike pep's identity-at-0 rule. Liveliness is per card, but variety is not a style, so it should not be hidden behind a setting. Confirmed by the owner on 2026-11-30, after the build-dark-then-switch-on alternative was offered and declined.
3. The draw rate stays as it is; only the pool grows (R6). Pairings are variants inside one act, not chained acts.
4. Held postures are ordinary long acts ordered by the mind's idle policy, not a separate layer with its own clock, which keeps the mind's single idle clock (CM4b).
5. Props (glasses, a phone) stay out until the Props milestone, and desktop-aware idles (R7) wait for M4.
6. S1 as built (2026-11-30). The hand inspect is an ordinary `case` in `acts.ts`. The `ActScript` interpreter and the shared timing record move to S2, whose eight acts are the first set that shares them; one act does not justify a table reader. The act already ends its arm 1 s before Natural's end, so the one-tick start lag does not show yet.
7. S1's gaze (3.3) needs no new arbiter method. Natural's frame names the glance's owner (`gaze.claim`), the MMD host maps it to `BodyPerformanceInput.gaze.idleAct`, and the act aims the gaze at the solved key's wrist only while that is true. A higher glance takes the claim and the look stops at once; the hand plays on. The look is aimed at the key, which the hand reaches about 0.7 s in, not at the previous tick's hand: the eyes lead the hand, as they do in a reach. The look is aimed from the eyes (`BodyRigTraits.eyes`, the bind midpoint of the eye bones), not the head bone: at a hand this close the eyes' offset from the head bone is about 10 degrees of parallax on Chisa. Rigs without eye bones fall back to the head bone.
8. The hand inspect's keys rise 1.3 times as long as the gesture layer's preparation (`ARM_FORMS` `pace`). That layer times a rise by wrist distance, and this key folds the elbow far over a short wrist path, so at 1.0 the elbow broke the act layer's smoothness bound (0.29 against 0.25 degrees per tick per tick on Chisa and Ellen). 4e's finger fan is left for a third variant.
9. S2 lands in three pull requests (2026-12-01). S2a adds the `ActScript` interpreter, the shared timing record and the scripted kinds that today's channels play (side bend, neck stretch, shake out, look up, outfit look, shoulder look, fly follow, head shake), weighted 0. S2b adds the anchors and the self-touch acts with reachability on the library rigs, also weighted 0. S2c gives every new kind, the hand inspect included, its drive weights; it is the one that changes default output (decision 2), judged against S0's baseline. The table is split by owner: Natural's `idle-scripts.ts` holds each phase's length range and look, `motion-driver-humanoid`'s `act-scripts.ts` each phase's pose, and the host's test holds their phase counts together. The record carries Natural's `start`; the performer's clock shares Natural's origin, so no mapping is needed. The foot acts of family D (toe tap, toe scuff, ankle roll) wait: the foot stage turns a foot about its ball by pitch only, with no yaw and no heel pivot. The bounce on the heels waits for S2c, because a new heel-raise variant changes that kind's draw. The hand shake is 3 Hz, not 4 to 6: faster, no visible size stays under the act layer's smoothness bound.
10. S2b (2026-12-01) adds eye rub, cheek scratch, lip tap and thigh drum as scripted kinds. Each solves its key once per side with `BodyReach` and plays it from the act layer as a share of the way from rest, with the wrist or the finger curls waving on top, instead of through the gesture layer's held form: a held form's arm is an override that would wipe the act's finger and wrist waves, and the act's own fade lets the arm go eased from any tick (the face acts over 1 s). The eye and the cheek are new fingertip seeds sized from ANSUR II (interpupillary breadth, menton-sellion length); the lips use the chin seed the covered mouth already takes for the mouth, 0.02 A higher; the thigh is a `hang` seed, the rest arm's wrist moved in onto the body from its side, so it needs no leg joints. The `hip` anchor waits for S5's hands on hips, the only act that uses it. Like the hand inspect, the four are out of the pool while she is settled in. The face acts look ahead while the hand is on the face: the key is solved against the head at rest, Natural's `idle-act` claim keeps a free glance from turning the face away from the fingertip, and the act aims the claimed gaze straight ahead on her body, level, whatever she looked at before. The lip tap and the drum need every finger bone of both hands, since they play in the finger joints.
11. S2c (2026-12-01) weights every new kind in Natural's `idleActivityWeights`, on body hosts only, at odds below the 4e acts': the hand inspect, the eight S2a kinds and the four S2b kinds each sit between 0.1 and 0.35 at a neutral drive and rise with the drive the catalogue names for them (tension for the neck stretch, shake out, shoulder look, cheek scratch, lip tap, drum and eye rub; sleepiness for the side bend, head shake and eye rub; solitude for the hand inspect, look up, fly follow and drum; warmth for the outfit look). The weights are odds, not motion, so BABEL was not used for them; it stays for durations and sizes. The heel rock's second variant, the bounce on the heels, lands here as decision 9 said: drawn half the time, twice the raises at 0.6 of the size and 0.3 to 0.45 s each. Natural lengthens a bounce to at least 0.3 s a raise, the fastest raise the act layer plays inside its smoothness bound (0.13 degrees per tick per tick), and the act layer allows for the rounding of end minus start, so a bounce never drops a raise.

    Readings, `idle-drive` at 600 s on Chisa, seeds 1 to 6, base `8a9faf81f` against this slice (Ellen seed 1 reads the same as Chisa seed 1, as in S0; base seeds 1 to 3 equal S0's):

    | Seed | Distinct kinds, base → tip | Acts | Longest still stretch (s) | Longest run before a repeat | New kinds drawn |
    | --- | --- | --- | --- | --- | --- |
    | 1 | 6 → 8 | 11 → 12 | 108 | 6 → 6 | shoulder look, fly follow, neck stretch, head shake |
    | 2 | 5 → 6 | 10 → 11 | 229 | 5 → 5 | neck stretch, look up |
    | 3 | 6 → 7 | 8 → 8 | 126 | 5 → 7 | look up |
    | 4 | 6 → 7 | 10 → 10 | 98 | 5 → 7 | fly follow, neck stretch |
    | 5 | 5 → 6 | 7 → 7 | 171 | 4 → 4 | shoulder look, look up, neck stretch |
    | 6 | 5 → 8 | 12 → 12 | 145 | 5 → 7 | neck stretch, look up, fly follow |
    | Median | 5.5 → 7 | 10 → 10.5 | 136 | 5 → 6.5 | |

    The draw rate is unchanged (decision 3), so the gain is in kinds, not acts; no kind played twice in a row in either. Only head and gaze kinds appear, and the arm kinds' share stays at zero in these runs: the mind settles her in after 120 s of idle (`SETTLE_SECONDS`), and a settled character draws none of `SETTLED_OUT`, which holds every new kind that moves an arm or the stance. At a neutral drive the new kinds are about 32 % of a standing draw and about 18 % of a settled one, so the self-touch acts, the hand inspect and the bounce play only in the first two minutes of each idle spell. Whether a settled character should keep some of them is a question for the settled pool, not for these weights.
12. S3 (2026-12-01) adds the nape scratch and the head rub as self-touch kinds, played like S2b's from the act layer. Each puts the fingertips behind the head, 0.05 A toward the arm's own side: the `nape` seed at the head bone, the base of the skull on these rigs, and the `occiput` seed halfway from the tragion to the top of the head (ANSUR II's 12.65 cm, scaled as the tuck's). Three things in the reach were needed, none of them a via on the way up. The fingertip march comes from behind her. The elbow may swing anywhere round the shoulder-hand ray, not only 10 to 80 degrees out. And the shoulder may take its other branch (`otherShoulderBranch`, abduction past 90 degrees with the flexion and twist turned half a turn): `solveArmKey` keeps abduction inside 90 degrees, and an arm raised up and back then reads as flexion past its limits, so no key solved on Chisa or Ellen before. The straight angle path from rest clears the proxies on the way up. The via is on the way home (`OFF_HEAD`, a phase that opens the elbow 30 degrees with the hand still behind the head): the elbow trails its course, so on a straight way down it stayed folded while the shoulder lowered, and on Ellen's left arm the palm came 0.018 A into the back of the head and the clearance corrector stepped the arm by 29.8 degrees per tick per tick. Let go early, the act fades the elbow in half the release for the same reason (let go 0.7 s in, Ellen's head rub stepped by 33.5 before), and holds the head and neck ahead until that fade ends (`holdHead`, a stack plan flag the gaze layer reads) while the eyes take the new look at once: a held look at yaw −30 degrees, taken 0.1 s into the rub, turned the back of Ellen's head 0.0056 A into her left knuckles. Holding the whole gaze instead swallowed a reaction's 0.4 s glance. The head waits at most 0.6 s, only on an early let-go of these two acts. The path-clearance check samples the palm from the wrist to the knuckles every tick of both acts on both arms of Chisa and Ellen against the body's proxies. The reach's own path check samples the forearm extended straight, not the bent hand, so it could not see that contact. A key behind the head must touch: the fingertip backs off the head 0.03 A at most, not the face's 0.2, and where no key touches at the anchor the anchor moves along the head up to 0.1 A further toward the arm's side or 0.04 A toward the midline (at the face's back-off, Ellen's left head rub held the fingertip 0.061 A off her head). The nape scratch plays in the finger joints, so like the lip tap and the drum it needs every finger bone of both hands. Both acts weigh by tension (the catalogue's sheepish and tense) and leave the pool when she settles in. The head holds still under the hand through the lift-off, as under a hand on the face.
13. S4 is split like S2: S4a (2026-12-01) the hands-together acts at the clasp (hand rub, hand wring, thumb twiddle), S4b the hand-to-arm contacts (upper-arm rub, cross-chest stretch, wrist glance), S4c the push stretch and the clap ending. S4a needs no new solve: both hands take the two-hand `clasp` keys the gesture layer already solves, from the act layer as S2b's self-touch keys are taken (`ActPose.key` now applies under both arms of a hands-together kind), so a rig without the clasp (no leg joints, or the anchor out of reach) does not play them (`hands` capability). The clasp's lower palm lies on the body's surface, and its palm samples, wrist to knuckles, came 0.009 to 0.016 A inside the body's proxies on the three fixture rigs, as the existing clasp act's do; the three acts hold both arms 4 degrees further forward at the shoulder, which clears them all. The rub bends both elbows together (5 degrees, 2 Hz), which slides the hands along each other 0.04 A each way: elbows bent against each other parted the palms by 0.026 to 0.028 A beyond the clasp's spacing. The wring turns both forearms together (12 degrees, 1.1 Hz). The twiddle circles the thumbs half a turn apart about a pose 20 degrees curled and 14 turned out, inside the thumb's limits: the clasp's upper hand holds its thumb 5 degrees from its lower limits, and a circle about it clamped and stepped the opposition by 0.4 degrees per tick per tick. Weights follow the catalogue: tension for the rub and the wring, a low mood for the wring, solitude and calm for the twiddle, like the hand inspect. They leave the pool when she settles in, as the clasp does. Their cued scenario is `idle-hands`: `idle-self-touch` already fills the time before she settles in.
14. S4b (2026-12-01) is the wrist glance, the push stretch and the clap; S4c is folded into it. The upper-arm rub and the cross-chest stretch are deferred: every key that crosses one hand to the other arm needs more upper-arm twist than the performer allows. A palm on the other upper arm, at its outside or its front, from either side, solved for its twist at swivels -60 to 80 degrees, needed 62 to 103 degrees on all five test rigs, and the stretched arm of the cross stretch needed 62 to 90 with its wrist just inside the other shoulder; the limit is 60 (`channels.ts`, from the first performer), and the soft limit compresses twist from about 47. Raising it moves the soft limit's knee on both sides, so it would change the hand inspect's and the wrist glance's held keys (twist about 55) as well; that is a body-wide joint-range decision for its own change, and S5's arms crossed meets the same limit. The clap and the push are symmetric two-hand keys that `BodyReach.pair` solves for both arms together through the clasp's key search (`claspKey`, which now takes the form): the clap's palms meet at the midline 0.35 A below the shoulders in front of the chest, fingers forward and tilted up, and face each other exactly: with the clasp's 30 degree roll allowance on each hand, the palms at the beat were 42 to 67 degrees off facing on the fixture rigs (review). The push's fingertips cross the midline by a quarter of a hand at shoulder height, palms out, pointing across and forward, searched from 1.35 A in front of the shoulders back toward the body; placed by the hand's middle instead, the tilted and turned hands' fingertips no longer crossed (review). A straight forearm with the hand pointing straight across needs more wrist extension than its -60 limit, so the push first stopped with the elbows bent 60 to 70 degrees; letting the hand point up to 60 degrees forward of across straightened the three fixture rigs' elbows to 5 to 16 degrees (the named fixtures keep 48 and 69). The push's search is the longest of the keys (about 120 ms on the named Chisa fixture), so a reach now shares its two-hand keys (the clasp's and `pair`'s, which start from the rest clavicles) with its forks: the act layer plays the keys the capability probe already searched, and its first tick of a push took 150 ms before (review) and 2.3 ms after. Fingertip keys start from the clavicles they are given, so they stay per reach: sharing them let a new performer inherit a key solved for an earlier one's pose (review). The MMD host's capability snapshot now copies the nested `selfTouch` and `hands` records as values too, so the probe runs when the scene loads the rig and not in the first frame that reads the idle drive (review). The clap plays as its own act, a clap of realisation, not as the arm swing's ending: plan 3.1 keeps existing acts' code, and the arm swing's is hand-written. Its hands rise held 10 degrees out at the shoulders and 8 straighter at the elbows (`CLAP_OPEN`), meet at the end of the 0.15 to 0.18 s second phase, the beat, rest together and part. The push holds the key, then the shoulders come forward 6 degrees and the upper back rounds (`PUSH_FAR`), which moves both hands together. Its rise and way home take 1.3 and 1.4 s at least: at 0.9 s the followers left the hands 0.04 A short of the key at the start of the hold, and Chisa's shoulder stepped 0.34 (rise) and 0.26 (way home, at 1.2 s) degrees per tick per tick. The wrist glance is a scripted act at a held key, `wrist-glance` (the hand inspect's place 0.1 A nearer the midline and 0.15 A lower, palm down), whose claimed gaze aims at the key's wrist as the hand inspect's does; it has its own capability (`wristGlance`) since it is one hand. Weights follow the catalogue: energy for the clap (like the arm swing), tiredness for the push, solitude for the wrist glance (the user away). All three leave the pool when she settles in, and `idle-hands` cues them (version 2).
15. S5 lands in four pull requests (2026-12-01): S5a the posture lifecycle and the clasp held long (`clasp-hold`), S5b contrapposto, S5c hands on the hips, S5d hands behind the back; arms crossed stays deferred with decision 14's twist limit. Contrapposto is its own slice: the base posture already holds full support to a side for a lognormal 4 to 75 s about half the time, so the support target alone would not show; it needs the rest layer's hip shift, which the act scripts cannot express today. `clasp-hold` is a scripted hands kind at the clasp key whose middle phase is a lognormal hold (median 49 s, 20 to 120 s at about two standard deviations, `POSTURE_HOLD`), so it reuses the hands acts' contact checks and their 1 s fade from any tick, which also serves as the act layer's exit. The settle reaches Natural as `NaturalMotion.settle`, a value set when the mind's intent arrives, not a frame input: the mind routes an order and the settle in the same batch from inside a frame's report flush, and a frame input read before that flush would admit the order first. Rule 1 of 3.4 did not hold for walks and clips: Natural releases no act when she walks or a clip plays, and the act layer only suppresses the act and resumes it afterwards. A posture now also ends when she walks (`traveling`, which a wander errand starts) and when the user leaves, which would otherwise hold off sleep by up to its hold; a clip the user plays while she holds one still only suppresses it, since Natural has no clip signal (a gap). The weight is 0.3 x (0.5 + warmth) x (1 - 0.5 x tension), polite and listening, cooldown 300 s, out of the pool when settled. A posture is refused, even when asked for, on a host whose drive lacks `body` or lists it as unreachable, since it would hold the idle slot for minutes with nothing to see (review). Because the settle comes 120 s into idle whatever she does, most drawn holds will end at the settle; posture length is a lab reading.
16. S5b (2026-12-02) is the contrapposto, `contrapposto`, a case kind of the act layer and not a scripted one: the act scripts move arms, trunk and head, and the contrapposto lives in the support target and the pelvis. Natural draws its side and holds it for 1.5 s + the posture hold + 1.5 s; the act holds the support target on the drawn leg and, in proportion to the weight she actually carries (`previous.support`) and eased over the 1.5 s at either end, takes the pelvis a quarter further over the stance foot (the rest's 1.25 lateral gain, 4f), drops the free hip 2 degrees more than the posture's 4.5 and counter-tilts the chest 2.5 degrees more than its 5.8. Scaling by the carried weight, not by the target, keeps the extras on the transfer's own easing and lets them follow when a walk or a clip takes the legs. On a rig without leg joints the pelvis term is left out, as the rest does. It is ungated, like the weight shift. Energy raises it and tension lowers it (0.25 x (1 + 0.5 x energy) x (1 - 0.6 x tension)); cooldown 300 s, out of the settled pool. `idle-postures` version 2 cues it beside the held clasp, ended by an emotion, by speech and by the second settle, 120 s after the last speech, and refused while she is settled.
17. S5c (2026-12-02) is hands on hips, `hands-on-hips`, a scripted hands kind with two variants, both hands (0) and the lead one (1, `otherKey` left empty so the other arm hangs), held for the posture hold between rises of 0.9 to 1.1 s. Its key is a new one-hand arm form, `hip`, that `BodyReach.hip` solves on the rig's body: the palm's middle one hand breadth under the iliac crest (ANSUR II's women: iliocristale 99.57 cm, trochanterion 84.54, lateral malleolus 6.27, hand breadth 7.82, so 0.092 leg lengths above the hip joints), marched in toward the hips' axis until 0.01 A from the body, the fingers 20 degrees past the surface's tangent and tilted down, the palm facing the axis, through the clasp's key search (`claspKey`). The search starts at her side and moves forward round the hip in 15 degree steps to 60, keys inside the soft limits' band first. The corrector models the hand as the forearm's straight extension, so at her side, where a real hand bends back at the wrist to lie on the pelvis, no key clears; all three fixture rigs land at 60 degrees, on the front of the hip with the fingers toward the midline and down, abduction 32 to 37 degrees and the elbow 98 to 107. Rendered on Chisa it reads as a hand on the hip; a hand at the side with the fingers forward needs a corrector hand that bends at the wrist, a body-wide change for its own slice. It gates under `hands` like the other hands kinds, and the rigs without leg joints refuse it. The key is a rest-pose arm pose that the additive act layer plays as offsets, so two things carried the hand off the hip over a 49 s hold under idle breath and sway after 30 s of idle (review): the base posture's weight shifts, which move the pelvis under the hand, and the arm generator's redrawn hanging pose (8 to 12 degrees of pronation), which rides under the offsets. The act holds the support target at 0, standing her square, until the way home, and takes the arm's offsets from the arm generator's living rest (`PerformanceContext.hand`) instead of the rest the key was solved on. The palm's middle then stays between 0.012 A inside the body's proxies and 0.077 A off them on the three fixture rigs (the key's own gap is 0.010 to 0.037); without the living rest it went 0.082 to 0.117 A off, and with weight shifts 0.070 to 0.091. The arm's idle noise and the trunk's sway still move it; following them exactly would need a per-tick key solve. The other held keys (the clasp, the self-touch keys) keep their offsets from the solved rest: their contact is hand to hand or brief. Energy and tension both raise it, confident or impatient (0.2 x (1 + 0.5 x energy + 0.5 x tension)); cooldown 300 s, out of the settled pool. `idle-postures` version 3 cues it at 52 and 66 s of scored time, each ended by an emotion 10 s later.
18. S5d (2026-12-02) is hands behind the back, `hands-behind`, a scripted hands kind with one variant: both hands at a new one-hand arm form, `back-hold` (seed `lower-back`), the right hand a clasp layer further back so it lies over the left. `BodyReach.backHold` puts the wrist low on her back near the midline, 0.03 leg lengths above the hip joints first and 0.06 next, and steps both wrists back from the body together until each arm's key, with the wrist neutral since the hands are hidden from the front, clears the body on the way; solved one arm at a time, the left wrist could step back past the right one's layer. Higher on the back the shoulder's 35 degree extension limit refused every key on the fixture rigs. The key's elbow points back and out, so the search runs the swivel from -120 to 10 degrees, outside the other forms' range. Straight from the hanging rest, the hand passed through the side of her hip and then into her buttocks on the Chisa test rig, so the act goes in and comes out through a via, `BACK_HOLD_VIA`: the key with the forearm turned 30 degrees out and the arm 10 degrees further out, so the elbows swing back before the hands turn in behind her. The key search checks both legs of that path, and a release fades the twist in half the release time, so a let-go takes the same way out. On the three fixture rigs the keys are flex -26 to -30 degrees, abduction 2 to 9, twist 35 to 52 and elbow 63 to 67, with the left wrist 0.053 to 0.068 A off the body and the right one 0.108 to 0.119; on the Chisa test rig the nearest clear key puts the wrist 0.14 A behind the body's proxies, which take in her hair and skirt there. The phases are 0.8 to 1 s to the via, 0.6 to 0.8 s to the key, the posture hold, and the same way back. It stands her square and takes the arm's offsets from the living rest, as hands on hips does. Solitude raises it and tension lowers it, waiting and patient (0.2 x (1 + 0.6 x solitude) x (1 - 0.5 x tension)); cooldown 300 s, out of the settled pool. `idle-postures` version 4 cues it at 200 s of scored time, ended by an emotion at 210 s: cued at 78 s it overlapped the arm posture of the emotion at 76 s, which lasts about 13 s, and the arms showed a blend of the two.
19. S6 (2026-12-02) is the card's idle habits, `CharacterProfile.habits`: an odds multiplier in [0, 2] for each of the catalogue's eight families (self-touch, clothing, upkeep, stance, postures, looking, play, tired; section 2's A to H, with E the postures), and up to two signature acts by kind name, each at 3 times its odds. Natural maps every drawn kind to a family (`IDLE_HABIT_FAMILY`; the short clasp and the eye rub count as self-touch) and multiplies the drive's weights by them, after the drive and before the settle and reach gates, so her mood still moves a favoured family and an unreachable signature stays out. Unset, the weights are untouched, so the pool equals S1 to S5's. The conductor sends the active card's habits with the drive, and the card editor sets them: a slider per family, 1 the default, and two signature pickers over the acts only a body performs, named as the motion devtools name them. The signature is stored by name, because the card's schema in `stage-shared` cannot import Natural's kinds; Natural ignores a name it does not know. A family at 1 and an empty signature are dropped, so a card that keeps every default stores no habits.

## 7. Deferred

- Adaptors outside idle (while `listening` or `thinking`, or between speech phrases): both the idle policy and the performer refuse acts in those modes today, and speech precedence would need new rules.
- Posture overlap: an act played over a held posture (3.4).
- The upper-arm rub and the cross-chest stretch (decision 14): they need upper-arm twist past the performer's 60 degree limit, a body-wide range decision.
- Clothing adaptors (catalogue B) that need body-model garment surfaces for the hands, and the spin, which needs the gait's in-place steps.
- A per-card style axis (amplitude, speed, hand style) fitted from the Bandai style pairs.
- A learned generator. The owner's 2026-11-30 ruling counts a trained model as generation, so a text-to-motion model trained on HumanML3D or BABEL could give `perform_action` an open vocabulary. Linux Electron runs WebGPU on SwiftShader, so runtime inference is likely too slow there, and retargeting and exact contacts are unsolved. If tried, start with an offline spike scored by the same per-act assertions; it yields a go or no-go, not shipped motion.

## 8. Not in this plan

Live2D, VRM (M5), the walk (see `walk-style.md`), dances and grooves, and any clip playback.
