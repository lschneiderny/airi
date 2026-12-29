import type { DialogLifecycleHost, ReportedDialog } from '@proj-airi/stage-ui/composables/dialog-lifecycle'
import type { RouteLocationNormalized, Router } from 'vue-router'

import type { PageReport } from '../../shared/window-history/page-report'
import type { Destination } from '../../shared/window-history/recording'

import { once } from 'es-toolkit'
import { isNavigationFailure, NavigationFailureType, START_LOCATION } from 'vue-router'

import { windowHistoryPageReport } from '../../shared/eventa'

type NavigationOutcome = Extract<PageReport, { type: 'navigation' }>['outcome']
type Without<Report, Key extends PropertyKey> = Report extends unknown ? Omit<Report, Key> : never

interface ReportChannel {
  emit: (event: typeof windowHistoryPageReport, report: PageReport) => unknown
}

/** The first entry that a route path is, or is below, decides. */
const DESTINATIONS_BY_PATH: [path: string, destination: Destination][] = [
  ['/settings/system/developer', 'developers'],
  // The devtools pages open from the developer settings.
  ['/devtools', 'developers'],
  ['/settings', 'settings'],
  ['/v2/settings', 'settings'],
  ['/stage', 'stage'],
  ['/chat', 'chat'],
  ['/chat-floating', 'chat'],
  ['/workspace', 'workspace'],
  ['/editor', 'editor'],
  ['/onboarding', 'onboarding'],
]

/** The page of a route, as the app declares it. It holds the name of a parameter, and never its value. */
function declaredPageOf(route: RouteLocationNormalized) {
  return route.matched.at(-1)
}

function destinationOf(route: RouteLocationNormalized): Destination {
  const path = declaredPageOf(route)?.path
  if (path === '/')
    return 'stage'
  return DESTINATIONS_BY_PATH.find(([prefix]) => path === prefix || path?.startsWith(`${prefix}/`))?.[1] ?? 'other'
}

/**
 * Tells main for window history where this page is and which dialogs are open, in the fixed words of the recording
 * format. Main decides whether anything is recorded. Call it before the first navigation.
 *
 * A navigation counts when it goes to another page of the app. A new parameter or query on the same page does not, and
 * neither does another surface of the fullscreen mode, which changes no route.
 *
 * Returns the host that the dialogs of the app report to. Two open dialogs of one kind count as one.
 */
export function installPageReports(context: ReportChannel, router: Pick<Router, 'afterEach' | 'onError'>): DialogLifecycleHost {
  let sequence = 0
  function report(facts: Without<PageReport, 'sequence'>): void {
    sequence += 1
    void context.emit(windowHistoryPageReport, { ...facts, sequence })
  }

  function reportNavigation(to: RouteLocationNormalized, from: RouteLocationNormalized, outcome: NavigationOutcome): void {
    if (from === START_LOCATION || declaredPageOf(to) !== declaredPageOf(from))
      report({ type: 'navigation', destination: destinationOf(to), outcome })
  }

  router.afterEach((to, from, failure) => {
    if (!failure)
      reportNavigation(to, from, 'succeeded')
    else if (isNavigationFailure(failure, NavigationFailureType.aborted))
      reportNavigation(to, from, 'cancelled')
    else if (isNavigationFailure(failure, NavigationFailureType.cancelled))
      reportNavigation(to, from, 'superseded')
  })
  router.onError((_error, to, from) => reportNavigation(to, from, 'failed'))

  const open: ReportedDialog[] = []
  return {
    opened(dialog) {
      if (!open.includes(dialog))
        report({ type: 'dialog', dialog, change: 'opened' })
      open.push(dialog)
      return once(() => {
        open.splice(open.indexOf(dialog), 1)
        if (!open.includes(dialog))
          report({ type: 'dialog', dialog, change: 'closed' })
      })
    },
  }
}
