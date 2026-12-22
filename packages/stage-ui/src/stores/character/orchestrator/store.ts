import type { SparkNotifyResponseControl } from '@proj-airi/core-agent/agents/spark-notify'
import type { WebSocketBaseEvent, WebSocketEventOf, WebSocketEvents } from '@proj-airi/server-sdk'
import type { NotifyObservation } from '@proj-airi/stage-shared/situation'

import type { CharacterRuntimeConfig } from '../runtime-config'

import { createSparkNotifyAgent } from '@proj-airi/core-agent/agents/spark-notify'
import { notifyTopicKey } from '@proj-airi/stage-shared/situation'
import { composePrompt } from '@proj-airi/stage-shared/stage-contract'
import { defineStore } from 'pinia'
import { onScopeDispose, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import { useCharacterNotebookStore } from '../'
import { useStageLiveStatePrompt } from '../../../composables/use-airi-runtime-prompt'
import { getEventSourceKey, getPromptSourceKey } from '../../../utils/event-source'
import { useLLM } from '../../ai/chat-llm/llm'
import { pluginInstructionsText, useChatPrompt } from '../../chat/prompt'
import { useChatSessionStore } from '../../chat/session-store'
import { useModsServerChannelStore } from '../../mods/api/channel-server'
import { useAiriCardStore } from '../../modules/airi-card'
import { useConsciousnessStore } from '../../modules/consciousness'
import { useSituationStore } from '../../situation'
import { ingestSparkNotify, notifyObservationFrom, TASK_SCHEDULER_SOURCE } from '../../situation/sensors/notify'
import { useCharacterRuntimeConfig } from '../runtime-config'

export { sparkNotifyCommandSchema } from '@proj-airi/core-agent/agents/spark-notify'

/**
 * How many notify ids each window remembers by topic key.
 *
 * Tuning: a reaction that the gate starts names only its notify topic, and each window looks the notify id up here.
 * Raise it if many notifications arrive before she speaks about an older one.
 */
const SPARK_NOTIFY_IDS_MAX = 256

export interface SparkNotifyTarget {
  sessionId?: string
  characterId?: string
}

function readMetadataString(metadata: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = metadata?.[key]
  return typeof value === 'string' && value.trim() ? value : undefined
}

export const useCharacterOrchestratorStore = defineStore('character-orchestrator', () => {
  const { stream } = useLLM()
  const consciousnessStore = useConsciousnessStore()
  const { t } = useI18n()
  const cardStore = useAiriCardStore()
  const runtimeConfig = useCharacterRuntimeConfig()
  const notebookStore = useCharacterNotebookStore()
  const chatSession = useChatSessionStore()
  const { buildChatPromptSegments } = useChatPrompt()
  const liveStatePrompt = useStageLiveStatePrompt()
  const modsServerChannelStore = useModsServerChannelStore()
  const situationStore = useSituationStore()

  const processing = ref(false)
  const pendingNotifies = ref<Array<WebSocketEventOf<'spark:notify'>>>([])

  const scheduledNotifies = ref<Array<{
    event: WebSocketEventOf<'spark:notify'>
    control?: SparkNotifyResponseControl & SparkNotifyTarget
    enqueuedAt: number
    nextRunAt: number
    attempts: number
    maxAttempts: number
    reason?: string
  }>>([])

  const attentionConfig = ref({
    tickIntervalMs: 2_000,
    taskNotifyWindowMs: 60_000,
    requeueDelayMs: 30_000,
    maxAttempts: 3,
  })

  /** The `data.id` of every notify this window handled, by its topic key, oldest first. */
  const sparkNotifyIds = new Map<string, string>()

  let tickTimer: ReturnType<typeof setInterval> | undefined
  /** Whether a leader term runs: only the leader handles notifications, so several windows never do the work twice. */
  let leading = false
  // The agent runs only for the commands of notifies addressed beyond the character. Whether the character speaks
  // about a notify is the situation gate's decision, so this agent has no reaction plugin and its text is ignored.
  // `characterId` is the character that answers: only the one on stage gets the tools that move the stage.
  const sparkNotifyAgentFor = (characterId: string) => createSparkNotifyAgent({
    runner: {
      run: request => stream(
        request.selectedChat.model,
        request.selectedChat.provider,
        request.conversation,
        {
          tools: request.tools,
          stageTools: () => characterId === runtimeConfig.resolveStageCharacter()?.characterId,
          providerId: request.selectedChat.providerId,
          supportsTools: request.policy.supportsTools,
          waitForTools: request.policy.waitForTools,
          toolChoice: request.policy.toolChoice,
          onStreamEvent: request.onStreamEvent,
          maxTokens: consciousnessStore.replyMaxTokens(request.selectedChat.providerId, request.selectedChat.model),
        },
      ),
    },
  })

  function rememberSparkNotifyId(event: WebSocketEventOf<'spark:notify'>, observation: NotifyObservation) {
    const id: unknown = event.data?.id
    if (typeof id !== 'string' || !id || !observation.eventId)
      return
    sparkNotifyIds.set(notifyTopicKey(observation.sourceKey, observation.eventId), id)
    const oldest = sparkNotifyIds.size > SPARK_NOTIFY_IDS_MAX ? sparkNotifyIds.keys().next().value : undefined
    if (oldest !== undefined)
      sparkNotifyIds.delete(oldest)
  }

  /**
   * Returns the `data.id` of the notify behind a notify topic key, when this window handled that notify.
   *
   * Use when:
   * - A spoken reaction names only its topic, for example one that the gate started in the leader, and the devtools
   *   reactions list of this window keys reactions by notify id.
   */
  function sparkNotifyIdOf(topicKey: string): string | undefined {
    return sparkNotifyIds.get(topicKey)
  }

  /** Whether a notify is addressed to any module besides the character, which only the commands-only agent serves. */
  function hasModuleDestinations(event: WebSocketEventOf<'spark:notify'>) {
    const destinations: unknown = event.data.destinations
    return Array.isArray(destinations) && destinations.some(destination => destination !== 'character')
  }

  function computeNextRunAt(event: WebSocketEventOf<'spark:notify'>, attempts: number) {
    const now = Date.now()
    const baseDelay = (() => {
      switch (event.data.urgency) {
        case 'immediate':
          return 0
        case 'soon':
          return 10_000
        case 'later':
          return 60_000
        default:
          return 30_000
      }
    })()

    return now + baseDelay + (attempts * attentionConfig.value.requeueDelayMs)
  }

  function removePending(eventId: string) {
    pendingNotifies.value = pendingNotifies.value.filter(item => item.data.id !== eventId)
  }

  function enqueueSparkNotify(
    event: WebSocketEventOf<'spark:notify'>,
    options?: {
      reason?: string
      nextRunAt?: number
      maxAttempts?: number
      control?: SparkNotifyResponseControl & SparkNotifyTarget
    },
  ) {
    if (!pendingNotifies.value.some(item => item.data.id === event.data.id)) {
      pendingNotifies.value.push(event)
    }

    scheduledNotifies.value.push({
      event,
      control: options?.control,
      enqueuedAt: Date.now(),
      nextRunAt: options?.nextRunAt ?? computeNextRunAt(event, 0),
      attempts: 0,
      maxAttempts: options?.maxAttempts ?? attentionConfig.value.maxAttempts,
      reason: options?.reason,
    })
  }

  /**
   * The character that a notify names, `undefined` when it names none, or `null` when the session or character it names
   * no longer resolves, for example because the character went to the recycle bin while the notify waited. A named
   * session decides alone. No other character may stand in for a named one, because the agent would then run with
   * that other character's provider, prompt, and memory.
   */
  function namedTargetOf(event: WebSocketEventOf<'spark:notify'>, target?: SparkNotifyTarget): CharacterRuntimeConfig | null | undefined {
    const metadata = event.data?.metadata as Record<string, unknown> | undefined
    const sessionId = target?.sessionId ?? readMetadataString(metadata, 'sessionId')
    if (sessionId)
      return runtimeConfig.resolveForSession(sessionId) ?? null
    const characterId = target?.characterId ?? readMetadataString(metadata, 'characterId')
    return characterId ? runtimeConfig.resolveForCharacter(characterId) ?? null : undefined
  }

  /** Whether a notify is for the character on stage: it names no target, or it names her. */
  function isForStageCharacter(event: WebSocketEventOf<'spark:notify'>, target?: SparkNotifyTarget): boolean {
    const named = namedTargetOf(event, target)
    return named === undefined || (named !== null && named.characterId === runtimeConfig.resolveStageCharacter()?.characterId)
  }

  async function processSparkNotify(
    event: WebSocketEventOf<'spark:notify'>,
    control?: SparkNotifyResponseControl & SparkNotifyTarget,
  ) {
    const named = namedTargetOf(event, control)
    if (named === null) {
      console.warn('Spark notify rejected: its target no longer exists')
      return undefined
    }
    // Only a notify without a target falls back to the character of the open chat, then to the one on stage.
    const resolved = named ?? runtimeConfig.resolveForSession(chatSession.activeSessionId) ?? runtimeConfig.resolveStageCharacter()

    // A device without characters has nobody to answer with.
    if (!resolved) {
      console.warn('Spark notify ignored: no target character')
      return undefined
    }

    const { provider: providerId, model } = resolved.consciousness
    if (!providerId || !model) {
      console.warn('Spark notify ignored: missing active provider or model')
      return undefined
    }

    await cardStore.ensureLive2DModelControlsForCharacter(resolved.characterId)
    const provider = await consciousnessStore.getChatProviderInstance(providerId, model)
    processing.value = true

    try {
      const result = await sparkNotifyAgentFor(resolved.characterId).handle({
        event,
        selectedChat: {
          providerId,
          model,
          provider,
        },
        // The stable stage contract belongs to the system prompt. Only the live state rides with the notify.
        // The agent reads the prompt and memory of the character that the notify is for, as the spoken route does.
        systemPrompt: composePrompt(buildChatPromptSegments({
          characterId: resolved.characterId,
          // The caller's system instructions are plugin text, so the composer caps them as on the spoken route.
          plugin: pluginInstructionsText(control?.messageOverride?.appendSystemInstructions),
          spark: t('base.prompt.spark-notify', { moduleName: getPromptSourceKey(event) }),
        })).text,
        // It describes the body on stage, so another character does not get it. Read here, after the waits above, because
        // another character can take the stage meanwhile.
        runtimePrompt: resolved.characterId === runtimeConfig.resolveStageCharacter()?.characterId ? liveStatePrompt.value : '',
        control: { ...control, commandsOnly: true },
      })
      if (!result.commands.length)
        return result

      for (const command of result.commands) {
        modsServerChannelStore.send({
          type: 'spark:command',
          data: command,
        })
      }

      return result
    }
    finally {
      processing.value = false
    }
  }

  /**
   * Handles one `spark:notify`. One for the character on stage becomes a situation observation, synchronously before the
   * first await, and the gate (or a widget reaction's forced turn) decides whether she speaks about it. One that names
   * another character stays out of her situation, and one whose named target no longer resolves is dropped. Only a notify with
   * destinations beyond `'character'`, or one whose caller forces a spark command, also runs the commands-only agent,
   * at once when it is immediate and the agent is idle, otherwise through the queue. Returns the agent result of an
   * immediate run, or `undefined`. A notify from a source the user does not share, such as the web extension while
   * browser sharing is off, is dropped before either step, so it reaches no model.
   */
  async function handleIncomingSparkNotify(
    event: WebSocketEventOf<'spark:notify'>,
    control?: SparkNotifyResponseControl & SparkNotifyTarget,
  ) {
    if (!situationStore.sharesSource(getEventSourceKey(event)))
      return undefined
    const named = namedTargetOf(event, control)
    if (named === null) {
      console.warn('Spark notify rejected: its target no longer exists')
      return undefined
    }
    if (isForStageCharacter(event, control))
      rememberSparkNotifyId(event, ingestSparkNotify(event, named?.characterId))
    if (!hasModuleDestinations(event) && !control?.forceSparkCommandResponse)
      return undefined

    if (event.data.urgency === 'immediate' && !processing.value) {
      return await processSparkNotify(event, control)
    }

    enqueueSparkNotify(event, { reason: 'spark:notify', control })
    return undefined
  }

  function enqueueDueTasks(now: number) {
    const dueTasks = notebookStore.getDueTasks(now, attentionConfig.value.taskNotifyWindowMs)
    if (!dueTasks.length)
      return

    for (const task of dueTasks) {
      const event: WebSocketEventOf<'spark:notify'> = {
        type: 'spark:notify',
        source: TASK_SCHEDULER_SOURCE,
        data: {
          id: `task-${task.id}`,
          eventId: `${task.id}:${task.revision}`,
          kind: 'reminder',
          urgency: task.priority === 'critical' ? 'immediate' : 'soon',
          headline: `Task reminder: ${task.title}`,
          note: task.details,
          destinations: ['character'],
          payload: {
            taskId: task.id,
            dueAt: task.dueAt,
            priority: task.priority,
          },
        },
      }

      // A reminder is for the character only, so it is an observation and never an agent run.
      const observation: NotifyObservation = {
        ...notifyObservationFrom(event, task.firstNotifiedAt ?? now),
        provenance: {
          kind: 'task-reminder',
          taskId: task.id,
          revision: task.revision,
          dueAtMs: task.dueAt ?? task.createdAt,
          priority: task.priority,
        },
      }
      situationStore.ingest(observation)
      rememberSparkNotifyId(event, observation)
      notebookStore.markTaskNotified(task.id, now + attentionConfig.value.requeueDelayMs)
    }
  }

  async function tick() {
    if (!leading || processing.value)
      return

    const now = Date.now()
    enqueueDueTasks(now)

    const nextIndex = scheduledNotifies.value.findIndex(item => item.nextRunAt <= now)
    if (nextIndex < 0)
      return

    const [next] = scheduledNotifies.value.splice(nextIndex, 1)
    removePending(next.event.data.id)

    try {
      await processSparkNotify(next.event, next.control)
    }
    catch (error) {
      if (next.attempts + 1 < next.maxAttempts) {
        scheduledNotifies.value = [...scheduledNotifies.value, {
          ...next,
          attempts: next.attempts + 1,
          nextRunAt: computeNextRunAt(next.event, next.attempts + 1),
        }]
        pendingNotifies.value = [...pendingNotifies.value, next.event]
      }
      else {
        console.warn('Dropped spark:notify after max attempts:', error)
      }
    }
  }

  function startTicker() {
    if (tickTimer)
      return

    tickTimer = setInterval(() => {
      void tick()
    }, attentionConfig.value.tickIntervalMs)
  }

  function stopTicker() {
    if (!tickTimer)
      return

    clearInterval(tickTimer)
    tickTimer = undefined
  }

  async function handleSparkEmit(_: WebSocketBaseEvent<'spark:emit', WebSocketEvents['spark:emit']>) {
    // Currently no-op
    return undefined
  }

  /**
   * Leads for one term of the window's leader tenure: handles the server channel's `spark:notify` and `spark:emit`
   * events and ticks the notify queue. The term's end stops both.
   */
  function lead() {
    leading = true
    onScopeDispose(modsServerChannelStore.onEvent('spark:notify', async (event) => {
      try {
        await handleIncomingSparkNotify(event)
      }
      catch (error) {
        console.warn('Failed to handle spark:notify event:', error)
      }
    }))
    onScopeDispose(modsServerChannelStore.onEvent('spark:emit', async (event) => {
      try {
        await handleSparkEmit(event)
      }
      catch (error) {
        console.warn('Failed to handle spark:emit event:', error)
      }
    }))
    startTicker()
    onScopeDispose(() => {
      leading = false
      stopTicker()
    })
  }

  onScopeDispose(stopTicker)

  return {
    processing,
    pendingNotifies,
    scheduledNotifies,
    attentionConfig,

    lead,
    startTicker,
    stopTicker,

    handleSparkNotify: handleIncomingSparkNotify,
    handleSparkEmit,
    isForStageCharacter,
    sparkNotifyIdOf,
  }
})
