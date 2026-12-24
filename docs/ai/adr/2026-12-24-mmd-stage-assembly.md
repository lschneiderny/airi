# One stage assembly builds the MMD stage for the scene and the headless runner

Date: 2026-12-24
Status: accepted. Issue [564](https://github.com/lschneiderny/airi/issues/564) under the architecture program [562](https://github.com/lschneiderny/airi/issues/562). Current rules: [Body ownership](../context/body-ownership.md) and the [Glossary](../context/glossary.md) entries "Stage assembly" and "Frame slot".

## Context

The MMD scene and the headless runner each wired the same chain by hand: the director, the body, the library body, the trace sampler, the composed pipeline stages, and the calls around the pipeline step. `pnpm qa:motion3d diff` and `pnpm perf:cost check`, which gate a body-motion change, ran the runner's wiring, so a pass said nothing about the order the app runs. The two wirings had drifted in seven inputs (issue [649](https://github.com/lschneiderny/airi/issues/649)). The scene's wiring sat inside `loadModel` and `renderLoop`, which upstream also edits.

## Decision

1. **One module assembles the stage.** `MMDStageAssembly` in `stage-ui-mmd` builds the body, the library pose and rig, the trace sampler and the composed stages for one loaded model, owns the bodies of the `natural` and `motion-trace` stages, and runs the director section and the pipeline step of each frame. The scene and the runner each construct it with one inputs object and call `frame()` once per frame.
2. **The order of the shared frame section is data.** `MMD_STAGE_FRAME_ORDER` lists its frame slots in order, each owned by the assembly or by the host, and `frame()` walks the list. The type of the host's step closures is derived from the list, so a new host slot fails the type check of every host that lacks it.
3. **Each host builds its own frame pipeline, when it builds one today.** The assembly hands its stages to a small animator port (`bind`, `layerClip`, `update`). The scene's port wraps the animation manager, which builds the pipeline before the body exists. The runner's port builds the pipeline last, on its own mixer. The pipeline captures the clean pose in its constructor, so moving that moment would change what a clip restores to.
4. **A host does what only it does.** The host constructs the Natural adapter and the stage performer, loads and unloads the performer, installs physics, owns the mixer and its clips, attaches the motion library by calling `attachLibrary`, and, in the runner, sets the idle drive once before the first frame. The assembly takes no flag that selects one host's way of doing these.
5. **Every input is required, and the seven differences are inputs.** A host with nothing for a member writes `null` or `undefined`. The seven inputs that the runner feeds differently from the app stay different, each as a typed member marked with its number in issue 649, so a later fix changes one value in one host.

## Considered options

- **A host port with all wiring behind it** (the assembly calls a "venue" object for everything). Its construction half was deep, but the frame half became a bag of callbacks with no order of its own.
- **A table of every step of the frame**, 28 slots from pixel ratio to the frame report, with the assembly walking all of them. It gave the host steps ids, which change the cost report, and it needed a new method on the animation manager. The table kept here covers the shared section only; issue [572](https://github.com/lschneiderny/airi/issues/572) extends it.
- **The assembly builds the pipeline.** Dropped because of decision 3.
- **Fixing the seven differences in the same change.** Dropped: each fix changes what the runner measures, so each needs its own before and after.

## Consequences

- The runner's traces and the cost report's frame steps are the same before and after the move. The scene does the same work in the same order on each frame.
- A change to the construction order, to the two stage bodies or to the director section is one edit that both hosts run, and the runner's checks cover it.
- The scene's closures stay in `MMD.vue`, in one fork-only function. Upstream's functions there hold calls into it.
- `body/fixture.ts`, the partial rigs in qa-tools and lab-tools, and the VRM host do not use the assembly.
