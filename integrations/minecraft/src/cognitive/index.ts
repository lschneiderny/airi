import type { ClientCommand } from '../debug'
import type { MineflayerPlugin } from '../libs/mineflayer'
import type { CognitiveEngineOptions, MineflayerWithAgents } from './types'

import { config } from '../composables/config'
import { DebugService } from '../debug'
import { McpReplServer } from '../debug/mcp-repl-server'
import { ChatMessageHandler } from '../libs/mineflayer'
import { createAgentContainer } from './container'

export function CognitiveEngine(options: CognitiveEngineOptions): MineflayerPlugin {
  let container: ReturnType<typeof createAgentContainer>
  let spawnHandler: (() => void) | null = null
  let mcpReplServer: McpReplServer | null = null
  /** Aborts with the connection. The debug service outlives it. */
  let debugCommands: AbortController | null = null
  let started = false

  return {
    async created(bot) {
      // Create container and get required services
      container = createAgentContainer(options)

      const { perceptionPipeline, brain, reflexManager, taskExecutor, airiBridge, minecraftContextService, eventBus, logger } = await container.resolve(
        'perceptionPipeline',
        'brain',
        'reflexManager',
        'taskExecutor',
        'airiBridge',
        'minecraftContextService',
        'eventBus',
        'logger',
      )
      const debugService = DebugService.getInstance()

      airiBridge.init()
      minecraftContextService.init()

      if (config.debug.mcp) {
        mcpReplServer = new McpReplServer(brain)
        mcpReplServer.start()
      }

      debugCommands = new AbortController()
      const { signal } = debugCommands
      const onDebugCommand = (type: ClientCommand['type'], handler: (command: ClientCommand) => void) =>
        signal.addEventListener('abort', debugService.onCommand(type, handler), { once: true })

      onDebugCommand('request_repl_state', () => {
        debugService.emit('debug:repl_state', brain.getReplState())
      })

      onDebugCommand('request_conversation', () => {
        brain.broadcastConversationState()
      })

      onDebugCommand('execute_repl', async (command) => {
        if (command.type !== 'execute_repl')
          return

        const code = command.payload?.code
        if (typeof code !== 'string') {
          debugService.emit('debug:repl_result', {
            source: 'manual',
            code: '',
            logs: [],
            actions: [],
            error: 'Invalid REPL request: code must be a string',
            durationMs: 0,
            timestamp: Date.now(),
          })
          return
        }

        const result = await brain.executeDebugRepl(code)
        // The connection that ran the script is gone. The client talks to the next one.
        if (signal.aborted)
          return

        debugService.emit('debug:repl_result', result)
      })

      // Initialize task executor with mineflayer instance
      taskExecutor.setMineflayer(bot)
      await taskExecutor.initialize()

      // Type conversion
      const botWithAgents = bot as unknown as MineflayerWithAgents
      botWithAgents.reflexManager = reflexManager

      const startCognitive = async () => {
        if (started)
          return
        started = true

        // Initialize layers
        reflexManager.init(botWithAgents)
        brain.init(botWithAgents)

        // The container builds a service on its first resolve, so the rule engine starts here, before perception.
        await container.resolve('ruleEngine')

        // Initialize perception pipeline (raw events + detectors)
        perceptionPipeline.init(botWithAgents)

        bot.onTick('tick', () => {
          // Empty listener
        })

        // NOTICE: EventBus trace forwarding disabled - trace logs removed to reduce noise
        // All events from EventBus were being forwarded to DebugService as trace events,
        // causing thousands of 'raw:sighted:entity_moved' entries in the logs.
        // Conscious layer (LLM) events are still logged separately.

        // Set message handling via EventBus
        const chatHandler = new ChatMessageHandler(bot.username)
        bot.bot.on('chat', (username, message) => {
          if (chatHandler.isBotMessage(username)) {
            // The bot's own chat line — it must not react to its own messages.
            return
          }

          if (message.trim().toLowerCase() === '!pause') {
            const paused = brain.togglePaused()
            bot.bot.chat(`[debug] Cognitive engine ${paused ? 'paused' : 'resumed'} (by ${username}).`)
            return
          }

          // Bridge chat directly into EventBus as a signal so Reflex can react to it.
          eventBus.emit({
            type: 'signal:chat_message',
            payload: Object.freeze({
              type: 'chat_message',
              description: `Chat from ${username}: "${message}"`,
              sourceId: username,
              confidence: 1.0,
              timestamp: Date.now(),
              metadata: {
                username,
                message,
              },
            }),
            source: {
              component: 'perception',
              id: 'chat',
            },
          })

          // Chat is handled via signal:chat_message only; no extra perception emission needed.
        })
      }

      if (bot.bot.entity) {
        await startCognitive()
      }
      else {
        spawnHandler = () => {
          void startCognitive().catch(error => logger.errorWithError('Failed to start the cognitive engine', error))
        }
        bot.bot.once('spawn', spawnHandler)
      }
    },

    async beforeCleanup(bot) {
      debugCommands?.abort()
      debugCommands = null

      if (mcpReplServer) {
        mcpReplServer.stop()
        mcpReplServer = null
      }

      if (container) {
        const { minecraftContextService, airiBridge, brain, taskExecutor, perceptionPipeline, ruleEngine, reflexManager } = await container.resolve(
          'minecraftContextService',
          'airiBridge',
          'brain',
          'taskExecutor',
          'perceptionPipeline',
          'ruleEngine',
          'reflexManager',
        )
        minecraftContextService.destroy()
        airiBridge.destroy()
        brain.destroy()
        await taskExecutor.destroy()
        perceptionPipeline.destroy()
        ruleEngine.destroy()
        reflexManager.destroy()
      }

      if (spawnHandler) {
        bot.bot.off('spawn', spawnHandler)
        spawnHandler = null
      }
      started = false

      bot.bot.removeAllListeners('chat')
    },
  }
}
