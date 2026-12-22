# Where generated motion stands (2026-12-12)

The runtime holds no recorded take. `scripts/dev-tools/recorded-motion.test.ts`, which `pnpm verify` runs, fails if the shipped app gains a lab dependency, a motion file or a long numeric table in a body-motion package. Since 2026-12-16 it also approves the curated motion library's files by their manifest (next section). Each fitted constant is held equal to its fixture by a lab-tools test, and `pnpm verify` runs that test when the fixture alone changes.

What is fitted, by scene:

- Walk: the head's pitch with each step ([PR 201](https://github.com/lschneiderny/airi/pull/201)), the pelvis travel ([PR 224](https://github.com/lschneiderny/airi/pull/224)), the arm swing and its form ([PR 233](https://github.com/lschneiderny/airi/pull/233), [PR 264](https://github.com/lschneiderny/airi/pull/264)), the legs ([PR 239](https://github.com/lschneiderny/airi/pull/239)), stride-to-stride variation ([PR 278](https://github.com/lschneiderny/airi/pull/278)), the palm's facing ([PR 286](https://github.com/lschneiderny/airi/pull/286)), the head's re-aimed turns ([PR 290](https://github.com/lschneiderny/airi/pull/290)), the stride's pace and the palm's turn ([PR 295](https://github.com/lschneiderny/airi/pull/295)), and that pass's regressions ([PR 301](https://github.com/lschneiderny/airi/pull/301)).
- Stand: two passes ([PR 268](https://github.com/lschneiderny/airi/pull/268), [PR 306](https://github.com/lschneiderny/airi/pull/306)).
- Talk: the head, measured and fitted ([PR 249](https://github.com/lschneiderny/airi/pull/249)), refitted with the trunk against many speakers ([PR 280](https://github.com/lschneiderny/airi/pull/280)), and the chest's split over the trunk's links fitted, with the oscillators' form shown to be what the speakers cannot tell apart and the motion held to Natural's speech state ([issue 308](https://github.com/lschneiderny/airi/issues/308)).

The reports are at `walk-form` version 15, `talk-form` version 2 and the stand fit's version 2, and the gate at version 10.

The run is not done. The owner has not rated the stand, the walk or the talk in the running app. The stand's and the talk's first scene reviews, issues [190](https://github.com/lschneiderny/airi/issues/190) and [191](https://github.com/lschneiderny/airi/issues/191), wait for the owner; issue 190 also holds the owner's call on the stand's stillness between shifts ([259](https://github.com/lschneiderny/airi/issues/259)).

Open follow-up issues on the tracker on 2026-12-12:

- Stand: 253, 254, 255, 257, 258, 259, 262, 283, 302, 303, 304, 305.
- Walk: 231, 232, 234, 235, 236, 237, 251, 252, 271, 272, 276, 284, 288, 296, 297, 298, 299.
- Talk: 240, 242, 243, 244, 248, 265, 266, 269, 274, 279.
- Site: none.
- Still open on the tracker though a merged pull request answered them: 202 (PR 233), 203 (PR 286), 204 (PR 224), 207 (PR 239), 219 (PRs 249 and 280), 230 (PR 264), 238 (PR 278), 273 (PR 290).
