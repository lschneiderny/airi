const imports = `import { MMDBody } from '@proj-airi/stage-ui-mmd/composables/mmd/body'
import { MMDFramePipeline } from '@proj-airi/stage-ui-mmd/composables/mmd/frame-pipeline'
`

/** A host with its own body and pipeline. Its imports come last, so a failed test name starts with the code. */
function host(code: string) {
  return `const body = new MMDBody(mmd, rig, { modelKey, input })\n${code}\n${imports}`
}

/** A host with its own assembly. */
function assembled(code: string) {
  return `const assembly = new MMDStageAssembly(inputs)\n${code}\nimport { MMDStageAssembly } from '@proj-airi/stage-ui-mmd/composables/mmd/stage-assembly'\n`
}

const rule = 'airi/mmd-stage-assembly'

/** Cases of `airi/mmd-stage-assembly` for `project-boundaries.test.ts`. */
export const mmdStageAssembly = {
  'a host leaves the MMD stage composition to the assembly': {
    path: 'packages/stage-ui-mmd/src/composables/mmd/probe.ts',
    rule,
    rejected: [
      'import { composeMMDStages } from \'./stage-composition\'\nconst stages = composeMMDStages({ body, host: {} })',
      'import { composeMMDStages as compose } from \'./stage-composition\'\nconst stages = compose({ body, host: {} })',
      'import * as composition from \'./stage-composition\'\nconst stages = composition.composeMMDStages({ body, host: {} })',
      'const { composeMMDStages: compose } = await import(\'./stage-composition\')',
      'const stages = (await import(\'./stage-composition\')).composeMMDStages({ body, host: {} })',
      'export { composeMMDStages } from \'./stage-composition\'',
      'export { composeMMDStages as compose } from \'./stage-composition\'',
      'export * from \'./stage-composition\'',
    ],
    accepted: [
      'import { MMD_POSE_STAGE_IDS } from \'./stage-composition\'',
      'import type { MMDHostStageId } from \'./stage-composition\'',
      'export type { MMDPoseStageId } from \'./stage-composition\'',
    ],
  },
  'a host leaves the stages of its MMD body to the assembly': {
    path: 'packages/qa-tools/src/t2-3d/probe.ts',
    rule,
    rejected: [
      host('const pipeline = new MMDFramePipeline({ mmd, mixer, poseStages: body.poseStages })'),
      host('pipeline.poseStages.push(...body.poseStages)'),
      host('pipeline.surfaceStages.push(body.surfaceStage)'),
      host('pipeline.poseStages.push(...body[\'poseStages\'])'),
      host('const { poseStages } = body'),
      host('const { surfaceStage: last } = body'),
      host('const own = body\nfor (const stage of own.poseStages)\n  stage.run(context)'),
      `import { MMDBody as Body } from '@proj-airi/stage-ui-mmd/composables/mmd/body'\nconst torso = new Body(mmd, rig, options)\nrun(torso.poseStages)`,
      `let torso: MMDBody | undefined\nrun(torso?.poseStages)\n${imports}`,
      `let torso\ntorso = new MMDBody(mmd, rig, options)\nrun(torso.poseStages)\n${imports}`,
      `run(new MMDBody(mmd, rig, options).poseStages)\n${imports}`,
      `function stagesOf(torso: MMDBody) {\n  return torso.poseStages\n}\n${imports}`,
      `function stagesOf({ poseStages }: MMDBody) {\n  return poseStages\n}\n${imports}`,
      `run((preview as MMDBody).surfaceStage)\n${imports}`,
      assembled('run(assembly.body.poseStages)'),
      assembled('run(assembly.body.surfaceStage)'),
      assembled('const { body } = assembly\nrun(body.poseStages)'),
      assembled('const { body: { poseStages } } = assembly'),
      assembled('const { body: { surfaceStage } } = assembly'),
      'let active: MMDStageAssembly | undefined\nrun(active?.body.surfaceStage)',
      'function stagesOf({ body }: MMDStageAssembly) {\n  return body.poseStages\n}',
      // A host that holds the body in a field or an object.
      'class Host {\n  readonly body\n  constructor() {\n    this.body = new MMDBody(mmd, rig, options)\n    run(this.body.surfaceStage)\n  }\n}',
      'class Host {\n  private torso: MMDBody | null = null\n  run() {\n    run(this.torso?.poseStages)\n  }\n}',
      'class Host {\n  constructor(private readonly body: MMDBody) {}\n  run() {\n    run(this.body.poseStages)\n  }\n}',
      'const own = { body: new MMDBody(mmd, rig, options) }\nrun(own.body.poseStages)',
      'interface Host { body: MMDBody }\nfunction stagesOf(own: Host) {\n  return own.body.poseStages\n}',
    ],
    accepted: [
      // The assembly, with the frame pipeline that the host owns.
      'const assembly = new MMDStageAssembly({ mmd, rig, animator: { bind: (stages) => {\n  pipeline = new MMDFramePipeline({ mmd, mixer, poseStages: stages.pose, surfaceStages: stages.surface })\n  return pipeline\n}, layerClip: () => null, update: delta => assembly.pipeline.step(delta) } })',
      'const ids = assembly.pipeline.poseStages.map(stage => stage.id)',
      // Partial rigs: a body for what it measures, and a pipeline with stages of its own.
      host('const pipeline = new MMDFramePipeline({ mmd, mixer })\nread(body.traits, body.bodyModel)\npipeline.step(1 / 60)'),
      host('const pipeline = new MMDFramePipeline({ mmd, mixer, poseStages: [library.stage] })\npipeline.poseStages.push({ id: \'probe\', run })'),
      'const summary = summarize({ poseStages: source.stages.pose })\nread(input.poseStages)',
      // Other values with the same property names.
      'run(preview.surfaceStage)',
      'const { surfaceStage } = preview',
      'run(preview.body.poseStages)',
      'const { body: { poseStages } } = preview',
      'const assembly = createPreview()\nrun(assembly.body.poseStages, assembly.body.surfaceStage)',
      'class Preview {\n  body = new PreviewBody()\n  run() {\n    run(this.body.poseStages, this.body.surfaceStage)\n  }\n}',
      host('function show(preview: { body: MMDBody, surfaceStage: PreviewStage }) {\n  run(preview.surfaceStage)\n}'),
      // The body makes its own stages.
      'class MMDBody {\n  constructor() {\n    this.surfaceStage = { id: \'body-diagnostics\', run }\n  }\n}',
      // The VRM host has the director and a renderer of its own.
      'const performer = new MMDStagePerformer()\nperformer.direct({ body: travel, directorMs })',
    ],
  },
  'the MMD scene leaves the stages of its body to the assembly': {
    path: 'packages/stage-ui-mmd/src/components/scenes/MMD.vue',
    rule,
    rejected: ['<script setup lang="ts">\nimport { MMDBody } from \'../../composables/mmd/body\'\n\nconst body = new MMDBody(mmd, rig, options)\nmanager.pipeline.poseStages.push(...body.poseStages)\n</script>\n'],
    accepted: ['<script setup lang="ts">\nimport { managedAnimator, MMDStageAssembly } from \'../../composables/mmd/stage-assembly\'\n\nconst assembly = new MMDStageAssembly({ animator: managedAnimator(manager) })\nconst ids = manager.pipeline.poseStages.map(stage => stage.id)\n</script>\n'],
  },
}
