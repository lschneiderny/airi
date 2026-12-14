<script setup lang="ts">
import type { OverlayLayer } from '../inspect/overlay'
import type { DisabledPairReason, InspectedBody, RigFinding } from '../inspect/rig-inspection'
import type { InspectorSnapshot, SideInspector } from '../inspect/side-inspector'
import type { SideHeading } from './sides'

import { GhostButton, Select } from '@proj-airi/ui'
import { computed } from 'vue'

import { bodiesOfTriangle } from '../inspect/model-inspection'
import { OVERLAY_COLORS, OVERLAY_LAYERS } from '../inspect/overlay'
import { MASS_RATIO_FLAG } from '../inspect/rig-inspection'

const props = defineProps<{
  sides: readonly SideHeading[]
  /** The physics each side ran. The inspector reads the rig as the secondary solver does, whatever a side ran. */
  solvers: readonly string[]
  inspectors: readonly SideInspector[]
  snapshots: readonly InspectorSnapshot[]
  layers: ReadonlySet<OverlayLayer>
  /** The selected rigid body, by index, on every side: the sides show one model. */
  selected: number | null
  focused: boolean
  hz: number
}>()

const emit = defineEmits<{
  'update:layers': [layers: ReadonlySet<OverlayLayer>]
  'select': [body: number | null]
  'focus': [on: boolean]
  /** Moves the clock to the run's frame. */
  'seek': [frame: number]
}>()

const LAYER_NAMES: Record<OverlayLayer, string> = {
  bones: 'Bones',
  constraints: 'Constraints',
  colliders: 'Colliders',
  samples: 'Samples',
  contacts: 'Inferred contacts',
  measured: 'Measured crossings',
}

const REASONS: Record<DisabledPairReason, string> = {
  'unexplained': 'no rule explains it: a missed contact (#303) or intended, undecided',
  'pinched': 'the resting arm sits inside this garment, so the body model keeps them apart',
  'own-sleeve': 'it hangs from this arm, as a sleeve or an ornament does: likely intended, unconfirmed',
  'empty-mask': 'its mask is empty, so it meets no collider at all; the rig does not say why',
  'unclassified': 'on no garment and not hanging from this arm: the inspector does not classify it',
}

function toggle(layer: OverlayLayer) {
  const next = new Set(props.layers)
  if (next.has(layer))
    next.delete(layer)
  else
    next.add(layer)
  emit('update:layers', next)
}

const first = computed(() => props.inspectors[0])
const bodyName = (body: number) => first.value?.inspection.rig.bodies[body]?.name || `body ${body}`
const colliderName = (collider: number) => bodyName(first.value?.inspection.rig.colliderBody[collider] ?? -1)
const fixed = (value: number) => value.toFixed(3)
const hex = (value: number) => `0x${(value >>> 0).toString(16).toUpperCase().padStart(4, '0')}`
const seconds = (scored: number) => `${scored.toFixed(2)} s`

/** The crossings at this frame, one row per arm segment and piece, with the bodies of its most crossed triangle. */
function crossingRows(index: number) {
  const inspector = props.inspectors[index]
  const snapshot = props.snapshots[index]
  if (!inspector || !snapshot)
    return []
  const rows = new Map<string, { label: string, triangles: Set<number>, interval: InspectorSnapshot['crossings'][number]['interval'], material: string, bodies: number[] }>()
  for (const crossing of snapshot.crossings) {
    const key = `${crossing.side} ${crossing.segment} × ${crossing.piece}`
    const row = rows.get(key) ?? { label: key, triangles: new Set(), interval: crossing.interval, material: crossing.material, bodies: bodiesOfTriangle(inspector.geometry, crossing.triangle, inspector.inspection.rig) }
    row.triangles.add(crossing.triangle)
    if (crossing.interval.seconds > row.interval.seconds)
      row.interval = crossing.interval
    rows.set(key, row)
  }
  return [...rows.values()]
}

function reasonOf(index: number, body: number, collider: number) {
  return props.inspectors[index]?.inspection.rig.findings.find((finding): finding is Extract<RigFinding, { kind: 'disabled-pair' }> => finding.kind === 'disabled-pair' && finding.body === body && finding.collider === collider)?.reason
}

/**
 * The deepest contacts, each with the body to name: for a disabled pair, the bodies of the sample that reject the
 * collider, since a shared link sample meets only what both its bodies allow.
 */
function contactRows(index: number) {
  const inspector = props.inspectors[index]
  const snapshot = props.snapshots[index]
  if (!inspector || !snapshot)
    return []
  return snapshot.contacts.slice(0, 8).map((contact) => {
    const bodies = inspector.inspection.rig.sampleBodies[contact.sample]
    const rejecting = contact.status === 'disabled' ? bodies.flatMap(body => reasonOf(index, body, contact.collider) ? [body] : []) : []
    const named = rejecting.length ? rejecting : bodies.slice(0, 1)
    return {
      ...contact,
      body: named[0],
      names: named.map(bodyName).join(' and '),
      reasons: rejecting.map(body => REASONS[reasonOf(index, body, contact.collider)!]).join('; '),
    }
  })
}

/** Why a side lists no crossing at this frame: a frame the report did not measure, or a measured frame without one. */
function measuredNothing(index: number): string {
  const report = props.inspectors[index]?.measured?.report
  const snapshot = props.snapshots[index]
  if (report?.armGarment.status === 'missing')
    return `Arm–garment contact measurement unavailable: ${report.armGarment.missing.join('; ') || 'the report gives no reason'}.`
  if (snapshot?.held)
    return 'A hidden part holds this pose, and the report measured the recording as it played, so its crossings are not shown.'
  if (snapshot?.scoredFrame === null)
    return 'The warm-up: the report measures the scored frames only.'
  return 'Measured, and no crossing at this frame.'
}

/** The rig's findings, counted by kind, and the disabled arm pairs by reason. */
function findingCounts(index: number) {
  const findings = props.inspectors[index]?.inspection.rig.findings ?? []
  const pairs = findings.filter(finding => finding.kind === 'disabled-pair')
  return {
    reasons: (Object.keys(REASONS) as DisabledPairReason[]).map(reason => ({ reason, count: pairs.filter(pair => pair.reason === reason).length })).filter(entry => entry.count > 0),
    gaps: findings.filter(finding => finding.kind === 'gap').length,
    disconnected: findings.filter(finding => finding.kind === 'disconnected').length,
    massRatios: findings.filter(finding => finding.kind === 'mass-ratio').length,
  }
}

const selectedBody = computed<InspectedBody | undefined>(() => props.selected === null ? undefined : first.value?.inspection.rig.bodies[props.selected])
const selectedFindings = computed(() => props.selected === null ? [] : first.value?.inspection.rig.findings.filter(finding => finding.body === props.selected || ('other' in finding && finding.other === props.selected)) ?? [])
const groupSize = computed(() => selectedBody.value && selectedBody.value.jointGroup >= 0 ? first.value?.inspection.rig.bodies.filter(body => body.jointGroup === selectedBody.value!.jointGroup).length ?? 0 : 0)

function wearText(body: InspectedBody): string {
  const { wear } = body
  if (wear.kind === 'garment')
    return `garment-${wear.garment}${wear.pinched ? ', pinched' : ''}`
  if (wear.kind === 'sleeve')
    return `hangs from the ${wear.side} arm (a sleeve or an ornament)`
  return body.arm ? `${body.arm.side} ${body.arm.segment}` : 'not classified'
}

function findingText(finding: RigFinding): string {
  switch (finding.kind) {
    case 'disabled-pair':
      return `Never meets ${colliderName(finding.collider)}: ${REASONS[finding.reason]}. Group ${finding.values.bodyGroup}, mask ${hex(finding.values.bodyMask)}; collider group ${finding.values.colliderGroup}, mask ${hex(finding.values.colliderMask)}.`
    case 'gap':
      return `${finding.other < 0 ? 'Along its bone' : `Along its link to ${bodyName(finding.other)}`}, samples ${fixed(finding.spacing)} apart with radius ${fixed(finding.radius)} leave ${fixed(finding.gap)} uncovered.`
    case 'disconnected':
      return finding.reason === 'no-joint' ? 'No joint holds it to a chain.' : finding.reason === 'held' ? 'The solver holds its bone at its drawn rotation.' : 'It has no valid bone; the reader drops it.'
    case 'mass-ratio':
      return `Its ${finding.joint === 'hang' ? 'hang joint' : 'link'} to ${bodyName(finding.body === props.selected ? finding.other : finding.body)} joins masses ${fixed(finding.mass)} and ${fixed(finding.otherMass)}, ${finding.ratio.toFixed(1)} times apart (flagged above ${MASS_RATIO_FLAG}, uncalibrated).`
  }
}

/**
 * Every body a reviewer may look for, grouped: the arm colliders, each garment, each side's sleeves and ornaments, and
 * the bodies flagged outside a chain or for a mass ratio.
 */
const bodyOptions = computed(() => {
  const bodies = first.value?.inspection.rig.bodies ?? []
  const findings = first.value?.inspection.rig.findings ?? []
  const flagged = (kind: 'disconnected' | 'mass-ratio') => [...new Set(findings.flatMap(finding => finding.kind === kind ? [finding.body] : []))].map(body => bodies[body])
  const option = (body: InspectedBody) => ({ label: body.name || `body ${body.index}`, value: body.index, description: `#${body.index} · ${body.boneName}` })
  const simulated = bodies.filter(body => body.role === 'simulated')
  const garments = [...new Set(simulated.flatMap(body => body.wear.kind === 'garment' ? [body.wear.garment] : []))].sort((a, b) => a - b)
  return [
    { groupLabel: 'Arm colliders', children: bodies.filter(body => body.role === 'collider' && body.arm).map(option) },
    ...garments.map(garment => ({ groupLabel: `garment-${garment}`, children: simulated.filter(body => body.wear.kind === 'garment' && body.wear.garment === garment).map(option) })),
    ...(['left', 'right'] as const).map(side => ({ groupLabel: `Hangs from the ${side} arm`, children: simulated.filter(body => body.wear.kind === 'sleeve' && body.wear.side === side).map(option) })),
    { groupLabel: 'Outside a chain', children: flagged('disconnected').map(option) },
    { groupLabel: `Mass ratio above ${MASS_RATIO_FLAG}`, children: flagged('mass-ratio').map(option) },
  ].filter(group => group.children.length)
})

const css = (hexColor: number) => `#${hexColor.toString(16).padStart(6, '0')}`
</script>

<template>
  <section :class="['flex flex-col gap-3 text-xs', 'text-neutral-600 dark:text-neutral-300']" aria-label="Rig inspector">
    <div :class="['flex flex-wrap items-center gap-1']">
      <span :class="['mr-1 text-neutral-500 dark:text-neutral-400']">Overlay</span>
      <GhostButton
        v-for="layer in OVERLAY_LAYERS"
        :key="layer"
        size="sm"
        :active="layers.has(layer)"
        :aria-pressed="layers.has(layer)"
        @click="toggle(layer)"
      >
        {{ LAYER_NAMES[layer] }}
      </GhostButton>
      <GhostButton size="sm" :disabled="!layers.size" @click="emit('update:layers', new Set())">
        All off
      </GhostButton>
      <!-- Select hands its attributes to a root that renders nothing, so a label names its trigger. -->
      <label :class="['ml-auto w-72 max-w-full']">
        <span :class="['sr-only']">Find a body</span>
        <Select
          :model-value="selected ?? undefined"
          :options="bodyOptions"
          placeholder="Find a body"
          size="sm"
          :content-min-width="288"
          @update:model-value="(body) => emit('select', typeof body === 'number' ? body : null)"
        />
      </label>
    </div>
    <p :class="['text-neutral-500 dark:text-neutral-400']">
      <span :style="{ color: css(OVERLAY_COLORS.measured) }">Magenta</span> triangles are measured: a report of this run found an arm's centreline crossing them on the deformed mesh.
      <span :style="{ color: css(OVERLAY_COLORS.disabled) }">Red</span> and <span :style="{ color: css(OVERLAY_COLORS.allowed) }">amber</span> samples are inferred from the rig's shapes on the recorded skeleton: red sits in a collider the solver never tests against it, amber deeper in an allowed collider than it rests.
      With every layer off the sides draw nothing extra.
    </p>

    <div :class="['grid gap-3']" :style="{ gridTemplateColumns: `repeat(${sides.length}, minmax(0, 1fr))` }">
      <div v-for="(side, index) in sides" :key="side.key" :class="['flex flex-col gap-2']">
        <h3 :class="['text-sm font-medium']">
          {{ side.title }}
        </h3>
        <template v-if="inspectors[index] && snapshots[index]">
          <p v-if="solvers[index] !== 'secondary'" :class="['text-amber-700 dark:text-amber-400']">
            This side ran {{ solvers[index] }}. The rig and its inferred contacts are read as the secondary solver reads them, so they describe its rules, not this side's physics.
          </p>
          <p :class="['font-mono tabular-nums']">
            Frame {{ snapshots[index].frame }}<template v-if="snapshots[index].scoredFrame !== null">
              · scored {{ snapshots[index].scoredFrame }} ({{ seconds(snapshots[index].scoredFrame! / hz) }})
            </template><template v-else>
              · warm-up
            </template>
          </p>
          <p>
            Arm collision setup: {{ inspectors[index].inspection.armCollision.status }}<template v-if="inspectors[index].inspection.armCollision.status === 'applied'">
              ({{ inspectors[index].inspection.armCollision.garmentBodies }} garment bodies joined)
            </template>
          </p>

          <h4 :class="['font-medium']">
            Measured on the mesh
          </h4>
          <p v-if="!inspectors[index].measured" :class="['text-neutral-500 dark:text-neutral-400']">
            This run has no secondary report, so nothing here is measured.
          </p>
          <template v-else>
            <ul :class="['flex flex-col gap-1']">
              <li v-for="row in crossingRows(index)" :key="row.label" :class="['flex flex-wrap items-baseline gap-1']">
                <span :style="{ color: css(OVERLAY_COLORS.measured) }">{{ row.label }}</span>
                <span>{{ row.triangles.size }} triangles of {{ row.material }}, interval {{ seconds(row.interval.from) }}–{{ seconds(row.interval.to) }}, interval peak depth {{ fixed(row.interval.peakDepth) }} of the arm</span>
                <GhostButton v-if="row.bodies.length" size="sm" @click="emit('select', row.bodies[0])">
                  Rig of {{ bodyName(row.bodies[0]) }}
                </GhostButton>
                <span v-else>(no simulated body moves its triangle)</span>
              </li>
              <li v-if="!crossingRows(index).length" :class="['text-neutral-500 dark:text-neutral-400']">
                {{ measuredNothing(index) }}
              </li>
            </ul>
            <details>
              <summary>Longest crossings of the run</summary>
              <ul :class="['flex flex-col gap-1']">
                <li v-for="entry in inspectors[index].measured!.longest()" :key="`${entry.side}${entry.segment}${entry.piece}`" :class="['flex flex-wrap items-baseline gap-1']">
                  <span>{{ entry.side }} {{ entry.segment }} × {{ entry.piece }}: {{ seconds(entry.from) }}–{{ seconds(entry.to) }}, {{ entry.seconds.toFixed(2) }} s</span>
                  <GhostButton size="sm" @click="emit('seek', inspectors[index].warmupFrames + Math.round(entry.from * 60))">
                    Go to its start
                  </GhostButton>
                </li>
              </ul>
            </details>
          </template>

          <h4 :class="['font-medium']">
            Inferred from the rig
          </h4>
          <ul :class="['flex flex-col gap-1']">
            <li v-for="contact in contactRows(index)" :key="`${contact.sample}-${contact.collider}`" :class="['flex flex-wrap items-baseline gap-1']">
              <span :style="{ color: css(contact.status === 'disabled' ? OVERLAY_COLORS.disabled : OVERLAY_COLORS.allowed) }">{{ contact.names }} in {{ colliderName(contact.collider) }}</span>
              <span>{{ fixed(contact.beyondRest) }} beyond rest (rest {{ fixed(contact.allowance) }}), {{ contact.status === 'disabled' ? `pair disabled by ${contact.names}: ${contact.reasons}` : 'allowed pair' }}</span>
              <GhostButton size="sm" @click="emit('select', contact.body)">
                Select
              </GhostButton>
            </li>
            <li v-if="!contactRows(index).length" :class="['text-neutral-500 dark:text-neutral-400']">
              No sample sits deeper than it rests at this frame.
            </li>
          </ul>
          <p>
            Rig: <template v-for="entry in findingCounts(index).reasons" :key="entry.reason">
              {{ entry.count }} arm pairs disabled ({{ entry.reason }}),
            </template>
            {{ findingCounts(index).gaps }} sample gaps, {{ findingCounts(index).disconnected }} bodies outside a chain,
            {{ findingCounts(index).massRatios }} mass ratios above {{ MASS_RATIO_FLAG }}.
          </p>
        </template>
        <p v-else :class="['text-neutral-500 dark:text-neutral-400']">
          Reading the rig…
        </p>
      </div>
    </div>

    <div v-if="selectedBody" :class="['flex flex-col gap-1 border-t pt-2', 'border-neutral-200 dark:border-neutral-800']">
      <div :class="['flex flex-wrap items-center gap-1']">
        <h4 :class="['text-sm font-medium']">
          {{ selectedBody.name || `body ${selectedBody.index}` }}
        </h4>
        <span :class="['font-mono']">#{{ selectedBody.index }} · bone {{ selectedBody.boneName }}</span>
        <GhostButton size="sm" :class="['ml-auto']" icon="i-solar:magnifer-zoom-in-linear" :active="focused" :aria-pressed="focused" :disabled="!focused && !selectedBody.boneName" @click="emit('focus', !focused)">
          {{ focused ? 'Stop the focus' : 'Focus the camera' }}
        </GhostButton>
        <GhostButton size="sm" @click="emit('select', null)">
          Clear
        </GhostButton>
      </div>
      <p>
        {{ selectedBody.role }} · {{ wearText(selectedBody) }} · mass {{ fixed(selectedBody.mass) }} ·
        group {{ selectedBody.collisionGroup }}, mask {{ hex(selectedBody.collisionMask) }}<template v-if="selectedBody.jointGroup >= 0">
          · joint group of {{ groupSize }} bodies (root #{{ selectedBody.jointGroup }})
        </template>
      </p>
      <p v-if="selectedBody.samples.length">
        {{ selectedBody.samples.length }} samples. May touch:
        <template v-for="entry in selectedBody.allowed" :key="entry.collider">
          {{ colliderName(entry.collider) }} (rest {{ fixed(entry.allowance) }}),
        </template>
        <template v-if="!selectedBody.allowed.length">
          no collider.
        </template>
      </p>
      <p v-if="selectedBody.shared.length">
        Shares link samples with {{ [...new Set(selectedBody.shared.map(entry => bodyName(entry.body)))].join(', ') }}: a shared sample meets only the colliders both bodies allow.
      </p>
      <ul :class="['flex flex-col gap-1']">
        <li v-for="(finding, findingIndex) in selectedFindings" :key="findingIndex">
          {{ findingText(finding) }}
        </li>
      </ul>
    </div>
  </section>
</template>
