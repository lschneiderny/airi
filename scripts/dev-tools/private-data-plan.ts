import { isAfter, isValid, parseISO, startOfDay } from 'date-fns'

import { escapeRegExp } from './lib/regexp'

/**
 * Who the local machine says the operator is. The check reads these at run time, so the repository never names them.
 * Each field is optional: a machine that does not report one is not checked for it.
 */
export interface LocalIdentity {
  /** The login name, matched as a whole word, so it catches `/home/<name>`, `<name>/feat/x`, and `<name>-laptop`. */
  username?: string
  /** The first label of the host name. */
  hostname?: string
  /** The Git author email. */
  email?: string
}

export interface ScannedLine {
  path: string
  line: number
  text: string
}

export type PrivateDataRule = 'local-identity' | 'home-path' | 'mount-path' | 'exception'

export interface PrivateDataFinding extends ScannedLine {
  rule: PrivateDataRule
  match: string
}

/** Login and host names too generic to mean a person; matching them would flag ordinary words. */
const genericNames = new Set(['admin', 'localhost', 'me', 'node', 'root', 'runner', 'ubuntu', 'user'])

/** A home folder of anyone but the reserved `user`. Placeholders such as `<user>` or `$USER` do not match. */
const homePath = /(?:\/home|(?<!\b[a-zA-Z]:[\\/]*)\/Users)\/(?!user\/)[\w.-]+\//g

const nameEdge = String.raw`[\p{L}\p{M}\p{N}_]`
/** A name may end in a hyphen. A final dot is read as the end of a sentence. */
const nameEnd = String.raw`[\p{L}\p{M}\p{N}_-]`
const nameChar = String.raw`[\p{L}\p{M}\p{N}_.-]`
const windowsUsers = String.raw`[a-z]:[\\/]+Users[\\/]+`

/**
 * A home folder on a Windows drive, with either slash, also escaped in a source string. A name with spaces counts whole
 * before a slash or at the end of a quoted path. Elsewhere only its first word counts, because prose may follow it.
 */
const windowsHome = new RegExp([
  String.raw`\b${windowsUsers}(?!user[\\/])${nameChar}+(?: +${nameChar}+)*[\\/]+`,
  String.raw`(?<=["'\x60])${windowsUsers}[.-]*${nameEdge}${nameChar}*(?: +${nameChar}+)+(?=["'\x60])`,
  String.raw`\b${windowsUsers}(?!user(?!\.*${nameEnd}))[.-]*${nameEdge}(?:${nameChar}*${nameEnd})?`,
].join('|'), 'giu')

/** A mounted volume, such as a NAS share or an external drive. */
const mountPath = /\/(?:mnt|media|Volumes)\/[\w.-]+/g

/**
 * A reviewed exception on the same line: `private-data-ok(<expiry YYYY-MM-DD>, <approver>): <reason>`. The approver is
 * the human who allowed it. The line fails again on the expiry day.
 */
const exceptionMarker = /private-data-ok\(([^,)]*),([^)]*)\):(.*)/

function identityPatterns(identity: LocalIdentity): RegExp[] {
  const words = [identity.username, identity.hostname]
    .filter((word): word is string => word !== undefined && word.length >= 3 && !genericNames.has(word.toLowerCase()))
    .map(word => new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(word)}(?![A-Za-z0-9])`, 'gi'))
  const email = identity.email?.includes('@') ? [new RegExp(escapeRegExp(identity.email), 'gi')] : []
  return [...words, ...email]
}

/** Why the exception on `text` does not hold, or `null` when it holds. */
function exceptionProblem(text: string, now: Date): string | null {
  const marker = exceptionMarker.exec(text)
  if (!marker)
    return 'no exception'
  const [, expiry, approver, reason] = marker
  const expires = parseISO(expiry.trim())
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry.trim()) || !isValid(expires))
    return 'private-data-ok needs an expiry date as YYYY-MM-DD'
  if (!approver.trim())
    return 'private-data-ok needs the name of the human who approved it'
  if (!reason.trim())
    return 'private-data-ok needs a reason after the colon'
  if (!isAfter(expires, startOfDay(now)))
    return `private-data-ok expired on ${expiry.trim()}`
  return null
}

/**
 * Private data on the scanned lines. With `identityOnly`, only the local identity is checked: content merged from
 * upstream names upstream contributors' own paths, which are already public.
 */
export function findPrivateData(lines: readonly ScannedLine[], identity: LocalIdentity, options: { now: Date, identityOnly?: boolean }): PrivateDataFinding[] {
  const patterns: [PrivateDataRule, RegExp][] = [
    ...identityPatterns(identity).map(pattern => ['local-identity', pattern] as [PrivateDataRule, RegExp]),
    ...(options.identityOnly ? [] : [['home-path', homePath], ['home-path', windowsHome], ['mount-path', mountPath]] as [PrivateDataRule, RegExp][]),
  ]
  const findings: PrivateDataFinding[] = []
  for (const line of lines) {
    const found = patterns.flatMap(([rule, pattern]) => [...line.text.matchAll(pattern)].map(match => ({ ...line, rule, match: match[0] })))
    if (!found.length)
      continue
    const problem = exceptionProblem(line.text, options.now)
    if (problem === null)
      continue
    findings.push(...found)
    if (problem !== 'no exception')
      findings.push({ ...line, rule: 'exception', match: problem })
  }
  return findings
}

/** The lines a `git diff --no-color --src-prefix=a/ --dst-prefix=b/` adds, with their new line numbers. */
export function addedLines(diff: string): ScannedLine[] {
  const lines: ScannedLine[] = []
  let path: string | null = null
  let next = 0
  let remaining = 0
  for (const text of diff.split('\n')) {
    // Only additions and context consume the destination range. An addition may itself look like a +++ header.
    if (remaining > 0) {
      if (text.startsWith('+') && path !== null)
        lines.push({ path, line: next, text: text.slice(1) })
      if (text.startsWith('+') || text.startsWith(' ')) {
        next++
        remaining--
      }
      continue
    }
    if (text.startsWith('+++ ')) {
      path = text === '+++ /dev/null' ? null : text.slice('+++ b/'.length).replace(/\t$/, '')
      continue
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(text)
    if (hunk) {
      next = Number(hunk[1])
      remaining = Number(hunk[2] ?? 1)
    }
  }
  return lines
}

/** The lines of a commit message that Git keeps: it strips `#` comment lines. */
export function messageLines(message: string): ScannedLine[] {
  return message.split('\n')
    .map((text, index) => ({ path: 'commit message', line: index + 1, text }))
    .filter(line => !line.text.startsWith('#'))
}

export function formatFinding(finding: PrivateDataFinding): string {
  const what = {
    'local-identity': 'names this machine\'s user, host, or Git email',
    'home-path': 'names a home folder; use /home/user',
    'mount-path': 'names a mounted volume; describe it, for example <NAS share>',
    'exception': 'has an invalid exception',
  }[finding.rule]
  return `${finding.path}:${finding.line}: ${what}: ${finding.match}`
}
