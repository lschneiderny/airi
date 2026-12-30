import type { AuthenticateReply, InspectionCall, InspectionReply } from '../window-inspection/protocol'

import { defineInvokeEventa } from '@moeru/eventa'

/**
 * The calls on the private inspection socket, see `../window-inspection/protocol.ts`. No window uses them. Import this
 * module directly: `airi-diagnostics` may load nothing of the rest of the contracts.
 *
 * Every protocol keeps the name of `inspectionAuthenticate`. A slash in a name would stop Eventa from sending it.
 *
 * The requests are `unknown`, because a client can send anything.
 */
export const inspectionAuthenticate = defineInvokeEventa<AuthenticateReply, unknown>('airi:window-inspection:authenticate')

export const inspectionCallEvent = <Call extends InspectionCall>(call: Call) => defineInvokeEventa<InspectionReply<Call>, unknown>(`airi:window-inspection:1:${call}`)
