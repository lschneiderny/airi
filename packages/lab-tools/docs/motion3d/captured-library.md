# Captured motion library

```bash
pnpm lab:motion3d captured build --reference <100STYLE directory> --out <library.json> [--zeroeggs <ZeroEGGS retarget bvh directory>]
```

`captured build` solves captured human takes into a library of stands and walk strides in the body performer's channels (`CAPTURED_CHANNELS` in `src/t2-3d/captured/library.ts`). A library is lab data for fitting a generator's constants to human capture. No runtime package holds or plays one ([generated motion ADR](../../../../docs/ai/adr/2026-12-05-generated-motion.md)). The command scores nothing.

- **Input.** `--reference` is a local copy of the 100STYLE dataset: `Frame_Cuts.csv` and one folder a style. The build reads the standing (`ID`) take of twelve styles whose stand is an ordinary one (arms hanging, trunk upright, head within 12 degrees of level; `STANDS` in `src/t2-3d/captured/build.ts`) and the neutral forward walk (`Neutral_FW`).
- **Solve.** `src/t2-3d/captured/solve.ts` turns each frame into the library's rig-independent channels, the arms through the inverse of the performer's forward kinematics.
  A stand becomes an idle clip at 15 Hz with the pelvis over the feet.
  From the walk the build keeps up to eight strides, the straightest first, whose heading turns less than 10 degrees from one left heel strike to the next, resamples each to 48 frames and makes it periodic.
- **Output.** It writes the library to `--out`, which is required, and prints the clips with their lengths, each channel's mean and range over the first stand and over the walk, and the weight side of each stand, so a library can be read before a fit uses it.

It exits 0 when the library is written, 2 on a usage error, a missing file or a take the build refuses, and 130 on interrupt. Neither the dataset nor a solved library is committed. The dataset's CC BY 4.0 licence permits sharing a library with the credit in its `source` field: Ian Mason, Sebastian Starke and Taku Komura, 2022, https://www.ianxmason.com/100style/.

## The local library with relaxed stands

With `--zeroeggs`, the stands come from another capture, and `--out` must be a `*.local.*` file, which Git ignores, so the result is not staged by accident. The name is no more than that guard: do not commit the file. No host reads the file. The walk is still the 100STYLE walk.

- **Input.** `--zeroeggs` is a local copy of the `.bvh` files of [ZeroEGGS as retargeted to the Geno skeleton](https://github.com/orangeduck/zeroeggs-retarget) (Ghorbani, Ferstl, Holden, Troje and Carbonneau, 2022; retarget by Daniel Holden).
  The build reads the five `Relaxed` takes, in which the actor parks her weight over one foot with the free hip dropped and shifts to the other every 10 to 30 s, and the `Still_0` take as the stand that the trunk angles are measured from.
- **Solve.** Every stretch of at least 12 s through which both feet stay planted becomes an idle clip.
  The actor speaks and gestures through these takes, so the build keeps only how she stands: a Gaussian low-pass of 0.35 s over the pelvis and the trunk keeps the stand and the weight shifts and removes the beats of her speech, and the head and the arms come from the 100STYLE stands, whose actor is silent with his arms hanging.
  The head keeps the facing it has in the 100STYLE stand while the chest leans and turns under it.
  Each shoulder keeps its angle to the vertical, so the arms hang while the chest leans.
  The 100STYLE stands play one after another above the chest, cross-faded over 1.5 s.
- **Licence.** ZeroEGGS is licensed CC BY-NC-ND 4.0, which forbids sharing anything made from it. The file is therefore never committed (Git ignores `*.local.*`) and never attached to a pull request. Its `idleSource` field carries the credit.
