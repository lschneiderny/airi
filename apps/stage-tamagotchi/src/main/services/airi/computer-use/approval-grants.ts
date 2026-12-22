import type { WebContents } from 'electron'

import type { ApprovalGrantMode, ApprovalGrantPreview, ApprovalGrantResult, TurboLane } from '../../../../shared/eventa/terminal-approval'
import type { PendingActionManager } from './action-manager'

import { readAutoScope } from './auto-policy'
import { ConsentPreviews, keyOf } from './consent-previews'

/**
 * The approval modes of the chats of the Runtime. A wider mode keeps the scope that its note showed, and only the latest
 * note grants it. A remembered mode shows no note and brings no token, so it reads its scope when it applies.
 */
export class ApprovalGrants {
  private readonly previews = new ConsentPreviews()
  /** The latest decision for each chat and lane. A decision that still reads its scope yields to a later one. */
  private readonly decisions = new Map<string, symbol>()

  constructor(private readonly actions: PendingActionManager, private readonly sources: {
    getRuntime: () => WebContents | undefined
    readCommandWorkspace?: () => Promise<string | undefined>
    readForegroundApp?: () => Promise<{ appName: string, windowTitle?: string } | undefined>
  }) {}

  /** The document of the Runtime ended. Its open notes and the decisions that still read their scope grant nothing. */
  clear() {
    this.previews.clear()
    this.decisions.clear()
  }

  /** The note of a wider mode freezes its scope under a token. */
  async preview(runtime: WebContents, sessionId: string, lane: TurboLane, mode: 'auto' | 'full'): Promise<ApprovalGrantPreview> {
    const scope = await readAutoScope(lane, mode, this.sources)
    if ('unavailableReason' in scope)
      return scope
    const token = this.previews.freeze({ runtimeId: runtime.id, sessionId, lane }, mode, scope)
    return { token, workspaceRoot: scope.workspaceRoot, appName: scope.frozenAppName }
  }

  async grant(runtime: WebContents, sessionId: string, lane: TurboLane, mode: ApprovalGrantMode, token?: string): Promise<ApprovalGrantResult> {
    const note = { runtimeId: runtime.id, sessionId, lane }
    const decision = Symbol(mode)
    this.decisions.set(keyOf(note), decision)
    if (mode === 'ask') {
      // Another window can still show a note of a wider mode. Ask is the later decision.
      this.previews.discard(note)
      this.actions.setGrant(lane, sessionId, runtime.id, 'ask')
      return 'ask'
    }
    // A note that another window replaced showed a scope that no longer applies, so its agreement grants nothing, also
    // when the mode is on already.
    const agreed = token === undefined ? undefined : this.previews.take(note, mode, token)
    if (token !== undefined && !agreed)
      return { unavailableReason: 'consent_stale' }
    // The note that the owner agreed to applies its scope, also when the mode is on already. With the same scope, the
    // grant stays and Auto starts its time again. A mode without a note keeps its scope.
    if (!agreed && this.actions.grantMode(lane, sessionId, runtime.id) === mode)
      return mode
    const scope = agreed ?? await readAutoScope(lane, mode, this.sources)
    if ('unavailableReason' in scope)
      return scope
    // The Runtime, its document, or the decision of the owner can change while the scope is read. A grant for what left
    // applies nothing.
    if (runtime !== this.sources.getRuntime() || this.decisions.get(keyOf(note)) !== decision)
      return this.actions.grantMode(lane, sessionId, runtime.id)
    this.actions.setGrant(lane, sessionId, runtime.id, mode, scope)
    return mode
  }
}
