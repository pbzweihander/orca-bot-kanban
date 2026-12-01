import { execFile, type ExecFileException } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  createEmptyCounts,
  createEmptySnapshot,
  type BoardCounts,
  type BoardOpenResult,
  type BoardSnapshot,
  type BotItemStatus,
  type BotKanbanItem,
  type BotSummary
} from './protocol'

export type CliRunner = (args: readonly string[]) => Promise<unknown>

export type TimerHandle = ReturnType<typeof setTimeout>

export type WorkerOptions = {
  cliRunner?: CliRunner
  now?: () => number
  debounceMs?: number
  setTimer?: (callback: () => void, delayMs: number) => TimerHandle
  clearTimer?: (handle: TimerHandle) => void
}

export type StatusBarTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

export type StatusBarState = {
  id: 'bot-kanban-status'
  text: string
  tone: StatusBarTone
  tooltip: string
}

export type ProcessEnvMap = Record<string, string | undefined>

const SNAPSHOT_KEY = 'snapshot'
const MOCK_SNAPSHOT_KEY = 'mockSnapshot'
const MOCK_MODE_KEY = 'mockMode'
const STATUS_BAR_ID = 'bot-kanban-status'
const COMMAND_REFRESH = 'bot-kanban.refresh'
const COMMAND_OPEN_BOARD = 'bot-kanban.openBoard'
const CLI_TIMEOUT_MS = 10_000
const CLI_MAX_BUFFER_BYTES = 8 * 1024 * 1024
const DEFAULT_DEBOUNCE_MS = 5_000
const CACHE_TTL_MS = 2_000
const OPEN_PAGE_LIMIT = '100'
const MAX_OPEN_PAGES = 5
const CLOSED_ITEM_LIMIT = '20'
const MAX_STDERR_CHARS = 300

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function positiveTimestampOrNull(value: unknown): number | null {
  const n = asNumberOrNull(value)
  return n !== null && n > 0 && n <= 8.64e15 ? n : null
}

function asNonEmptyStringOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function truncateText(text: string, maxChars = MAX_STDERR_CHARS): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxChars) return normalized
  return `${normalized.slice(0, maxChars)}…`
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim()
  }
  return typeof err === 'string' && err.trim().length > 0
    ? err.trim()
    : '알 수 없는 오류가 발생했습니다.'
}

export function extractCliEnvelopeError(stdout: string): string | null {
  const trimmed = stdout.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (!isRecord(parsed) || parsed.ok !== false) return null
    const errObj = isRecord(parsed.error) ? parsed.error : null
    const code = asNonEmptyStringOrNull(errObj?.code)
    const msg = asNonEmptyStringOrNull(errObj?.message)
    if (code && msg) return `[${code}] ${truncateText(msg)}`
    if (msg) return truncateText(msg)
    if (code) return `CLI error (${code})`
    return 'CLI returned ok: false'
  } catch {
    return null
  }
}

function isTimeoutError(error: ExecFileException): boolean {
  return (
    error.killed === true ||
    error.signal === 'SIGTERM' ||
    error.code === 'ETIMEDOUT'
  )
}

export function resolveOrcaCliCommand(env: ProcessEnvMap = process.env): string {
  const configured = env.ORCA_CLI_COMMAND?.trim()
  if (configured) return configured

  if (process.platform === 'linux') {
    const userData = env.ORCA_USER_DATA_PATH?.trim() || join(homedir(), '.config', 'orca')
    const shimPath = join(userData, 'linux-orca-cli-shim', 'orca')
    if (existsSync(shimPath)) return shimPath
    return 'orca-ide'
  }

  return 'orca'
}

export function createExecFileCliRunner(
  command = resolveOrcaCliCommand(),
  timeoutMs = CLI_TIMEOUT_MS
): CliRunner {
  return (args: readonly string[]) =>
    new Promise((resolve, reject) => {
      const childEnv: ProcessEnvMap = { ...process.env }
      delete childEnv.ORCA_ENVIRONMENT
      delete childEnv.ORCA_PAIRING_CODE

      const subcommandLabel =
        args
          .filter((arg) => /^[a-z]+(?:-[a-z]+)*$/.test(arg))
          .slice(0, 3)
          .join(' ') || 'cli'

      execFile(
        command,
        [...args],
        {
          timeout: timeoutMs,
          maxBuffer: CLI_MAX_BUFFER_BYTES,
          windowsHide: true,
          env: childEnv
        },
        (error, stdout, stderr) => {
          if (error) {
            if (isTimeoutError(error)) {
              reject(new Error(`orca ${subcommandLabel} timed out after ${timeoutMs}ms`))
              return
            }
            const envelopeMessage =
              typeof stdout === 'string' && stdout.length > 0
                ? extractCliEnvelopeError(stdout)
                : null
            if (envelopeMessage) {
              reject(new Error(envelopeMessage))
              return
            }
            const stderrText =
              typeof stderr === 'string' && stderr.trim().length > 0
                ? truncateText(stderr, MAX_STDERR_CHARS)
                : null
            const fallback =
              stderrText ?? truncateText(error.message || 'CLI execution failed', MAX_STDERR_CHARS)
            reject(new Error(`orca ${subcommandLabel} failed: ${fallback}`))
            return
          }

          try {
            const parsed: unknown = JSON.parse(stdout)
            if (isRecord(parsed) && parsed.ok === false) {
              reject(new Error(extractCliEnvelopeError(stdout) ?? 'CLI returned ok: false'))
              return
            }
            resolve(parsed)
          } catch {
            reject(new Error(`orca ${subcommandLabel} returned invalid JSON`))
          }
        }
      )
    })
}

function parseItemStatus(raw: unknown): BotItemStatus | null {
  if (typeof raw !== 'string') return null
  switch (raw.trim().toLowerCase()) {
    case 'needs-you':
    case 'needs_you':
      return 'needs-you'
    case 'in-progress':
    case 'in_progress':
      return 'in-progress'
    case 'waiting':
      return 'waiting'
    case 'planned':
      return 'planned'
    case 'done':
      return 'done'
    case 'canceled':
    case 'cancelled':
      return 'canceled'
    default:
      return null
  }
}

export function normalizeItemStatus(raw: unknown): BotItemStatus {
  return parseItemStatus(raw) ?? 'planned'
}

export function extractWaitText(wait: unknown): string | null {
  if (typeof wait === 'string') return asNonEmptyStringOrNull(wait)
  if (isRecord(wait)) {
    return (
      asNonEmptyStringOrNull(wait.text) ??
      asNonEmptyStringOrNull(wait.note) ??
      asNonEmptyStringOrNull(wait.reason)
    )
  }
  return null
}

export function extractQuestionText(question: unknown): string | null {
  if (typeof question === 'string') return asNonEmptyStringOrNull(question)
  if (Array.isArray(question)) {
    const parts = question
      .map((entry) => extractQuestionText(entry))
      .filter((entry): entry is string => entry !== null)
    return parts.length > 0 ? parts.join(' / ') : null
  }
  if (isRecord(question)) {
    if (Array.isArray(question.questions)) {
      const nested = extractQuestionText(question.questions)
      if (nested) return nested
    }
    return (
      asNonEmptyStringOrNull(question.text) ??
      asNonEmptyStringOrNull(question.ask) ??
      asNonEmptyStringOrNull(question.question) ??
      asNonEmptyStringOrNull(question.prompt) ??
      asNonEmptyStringOrNull(question.comment)
    )
  }
  return null
}

function addCountByStatus(counts: BoardCounts, status: BotItemStatus, amount: number): void {
  if (!Number.isFinite(amount) || amount <= 0) return
  switch (status) {
    case 'needs-you':
      counts.needsYou += amount
      break
    case 'in-progress':
      counts.inProgress += amount
      break
    case 'waiting':
      counts.waiting += amount
      break
    case 'planned':
      counts.planned += amount
      break
    case 'done':
      counts.done += amount
      break
    case 'canceled':
      counts.canceled += amount
      break
  }
}

function mergeMaxCounts(a: BoardCounts, b: BoardCounts): BoardCounts {
  return {
    needsYou: Math.max(a.needsYou, b.needsYou),
    inProgress: Math.max(a.inProgress, b.inProgress),
    waiting: Math.max(a.waiting, b.waiting),
    planned: Math.max(a.planned, b.planned),
    done: Math.max(a.done, b.done),
    canceled: Math.max(a.canceled, b.canceled)
  }
}

function addCountsInto(target: BoardCounts, delta: BoardCounts): void {
  target.needsYou += delta.needsYou
  target.inProgress += delta.inProgress
  target.waiting += delta.waiting
  target.planned += delta.planned
  target.done += delta.done
  target.canceled += delta.canceled
}

function parseRawPage(
  bot: { id: string; name: string },
  payload: unknown
): {
  items: BotKanbanItem[]
  reportedCounts: BoardCounts | null
  nextCursor: string | null
} {
  const root = isRecord(payload) && isRecord(payload.result) ? payload.result : payload
  const rawItems = isRecord(root) && Array.isArray(root.items) ? root.items : []
  const items: BotKanbanItem[] = []

  for (const rawItem of rawItems) {
    if (!isRecord(rawItem)) continue
    const status = normalizeItemStatus(rawItem.status)
    const number = asNumberOrNull(rawItem.number) ?? 0
    const uid = asNonEmptyStringOrNull(rawItem.uid) ?? `${bot.id}:${number}`
    const owner = isRecord(rawItem.owner) ? rawItem.owner : null
    const itemBotId = asNonEmptyStringOrNull(owner?.botId) ?? bot.id
    const itemBotName = asNonEmptyStringOrNull(owner?.name) ?? bot.name
    const title = asNonEmptyStringOrNull(rawItem.title) ?? `일감 #${number}`
    const createdAt = positiveTimestampOrNull(rawItem.createdAt) ?? 0
    const updatedAt =
      positiveTimestampOrNull(rawItem.updatedAt) ??
      positiveTimestampOrNull(rawItem.lastActivityAt) ??
      createdAt

    items.push({
      uid,
      number,
      botId: itemBotId,
      botName: itemBotName,
      title,
      status,
      doneMeans: asNonEmptyStringOrNull(rawItem.doneMeans),
      waitText: extractWaitText(rawItem.wait),
      questionText: extractQuestionText(rawItem.question),
      updatedAt,
      createdAt
    })
  }

  const rawCounts = isRecord(root) && isRecord(root.counts) ? root.counts : null
  let reportedCounts: BoardCounts | null = null
  if (rawCounts) {
    for (const [key, val] of Object.entries(rawCounts)) {
      const status = parseItemStatus(key)
      const countNum = asNumberOrNull(val)
      if (status !== null && countNum !== null) {
        reportedCounts ??= createEmptyCounts()
        addCountByStatus(reportedCounts, status, countNum)
      }
    }
  }

  const nextCursor = isRecord(root) ? asNonEmptyStringOrNull(root.nextCursor) : null
  return { items, reportedCounts, nextCursor }
}

function isOpenStatus(status: BotItemStatus): boolean {
  return (
    status === 'needs-you' ||
    status === 'in-progress' ||
    status === 'waiting' ||
    status === 'planned'
  )
}

function countsFromBotSummary(summary: BotSummary): BoardCounts {
  return {
    needsYou: summary.needsYouCount,
    inProgress: summary.inProgressCount,
    waiting: summary.waitingCount,
    planned: summary.plannedCount ?? 0,
    done: summary.doneCount,
    canceled: summary.canceledCount ?? 0
  }
}

/**
 * A bot as `orca bot list` reports it. `bot list` reads the roster of every computer this Orca is
 * paired with, so a bot on a paired server carries `server.on`, the selector that reaches that
 * server. `bot item list --bot` only resolves bots on the runtime the CLI talks to, so item reads
 * for such a bot must go to its server with `--environment <on>`.
 */
export type BotRef = { id: string; name: string; environment: string | null }

/** `bot item list` arguments for a bot, routed to the runtime that owns it. */
export function botItemListArgs(bot: BotRef, rest: readonly string[]): string[] {
  const args = ['bot', 'item', 'list', `--bot=${bot.id}`]
  if (bot.environment !== null) {
    args.push(`--environment=${bot.environment}`)
  }
  return [...args, ...rest]
}

/** The bots in a `bot list --json` payload, with the server each one runs on. */
export function parseBotRoster(botList: unknown): BotRef[] {
  const bots: BotRef[] = []
  const botRoot = isRecord(botList) && isRecord(botList.result) ? botList.result : botList
  const list = isRecord(botRoot) && Array.isArray(botRoot.bots) ? botRoot.bots : []
  for (const entry of list) {
    if (!isRecord(entry)) continue
    const name = asNonEmptyStringOrNull(entry.name)
    const id = asNonEmptyStringOrNull(entry.id) ?? name
    if (!id || !name) continue
    const environment = isRecord(entry.server) ? asNonEmptyStringOrNull(entry.server.on) : null
    bots.push({ id, name, environment })
  }
  return bots
}

async function fetchBotOpenPages(
  cliRunner: CliRunner,
  bot: BotRef
): Promise<{
  items: BotKanbanItem[]
  reportedCounts: BoardCounts | null
  truncated: boolean
}> {
  const seenUids = new Set<string>()
  const seenCursors = new Set<string>()
  const collected: BotKanbanItem[] = []
  let combinedReported: BoardCounts | null = null
  let cursor: string | null = null
  let truncated = false

  for (let page = 0; page < MAX_OPEN_PAGES; page++) {
    const args = botItemListArgs(bot, ['--limit', OPEN_PAGE_LIMIT])
    if (cursor !== null) {
      args.push('--cursor', cursor)
    }
    args.push('--json')

    const payload = await cliRunner(args)
    const parsed = parseRawPage(bot, payload)

    if (parsed.reportedCounts) {
      combinedReported = combinedReported
        ? mergeMaxCounts(combinedReported, parsed.reportedCounts)
        : parsed.reportedCounts
    }

    for (const item of parsed.items) {
      if (seenUids.has(item.uid)) continue
      seenUids.add(item.uid)
      collected.push(item)
    }

    if (!parsed.nextCursor || parsed.items.length === 0) {
      cursor = null
      break
    }
    if (seenCursors.has(parsed.nextCursor)) {
      cursor = null
      break
    }
    seenCursors.add(parsed.nextCursor)
    cursor = parsed.nextCursor

    if (page === MAX_OPEN_PAGES - 1) {
      truncated = true
    }
  }

  return { items: collected, reportedCounts: combinedReported, truncated }
}

async function fetchSingleBotBoardData(
  cliRunner: CliRunner,
  bot: BotRef,
  previousSnapshot: BoardSnapshot | null
): Promise<{
  summary: BotSummary
  items: BotKanbanItem[]
  counts: BoardCounts
  openTruncated: boolean
  closedHasMore: boolean
  error: string | null
}> {
  const prevBot =
    previousSnapshot?.bots.find((b) => b.id === bot.id || b.name === bot.name) ?? null
  const prevBotItems = previousSnapshot
    ? previousSnapshot.items.filter((it) => it.botId === bot.id || it.botName === bot.name)
    : []

  const [openSettled, closedSettled] = await Promise.allSettled([
    fetchBotOpenPages(cliRunner, bot),
    cliRunner(
      botItemListArgs(bot, ['--status', 'done,canceled', '--limit', CLOSED_ITEM_LIMIT, '--json'])
    )
  ])

  if (openSettled.status === 'rejected') {
    const errReason = formatErrorMessage(openSettled.reason)
    if (prevBot || prevBotItems.length > 0) {
      const fallbackCounts = prevBot ? countsFromBotSummary(prevBot) : createEmptyCounts()
      if (!prevBot) {
        for (const it of prevBotItems) addCountByStatus(fallbackCounts, it.status, 1)
      }
      const openCount =
        fallbackCounts.needsYou +
        fallbackCounts.inProgress +
        fallbackCounts.waiting +
        fallbackCounts.planned
      const summary: BotSummary = prevBot
        ? {
            ...prevBot,
            id: bot.id,
            name: bot.name,
            plannedCount: prevBot.plannedCount ?? 0,
            canceledCount: prevBot.canceledCount ?? 0,
            truncated: Boolean(prevBot.truncated)
          }
        : {
            id: bot.id,
            name: bot.name,
            openCount,
            needsYouCount: fallbackCounts.needsYou,
            inProgressCount: fallbackCounts.inProgress,
            waitingCount: fallbackCounts.waiting,
            plannedCount: fallbackCounts.planned,
            doneCount: fallbackCounts.done,
            canceledCount: fallbackCounts.canceled,
            truncated: false
          }
      const prevClosedCount = prevBotItems.filter((it) => !isOpenStatus(it.status)).length
      return {
        summary,
        items: prevBotItems,
        counts: fallbackCounts,
        openTruncated: summary.truncated,
        closedHasMore: fallbackCounts.done + fallbackCounts.canceled > prevClosedCount,
        error: `${bot.name} 일감 갱신 실패 (이전 데이터 유지): ${errReason}`
      }
    }

    const emptyCounts = createEmptyCounts()
    return {
      summary: {
        id: bot.id,
        name: bot.name,
        openCount: 0,
        needsYouCount: 0,
        inProgressCount: 0,
        waitingCount: 0,
        plannedCount: 0,
        doneCount: 0,
        canceledCount: 0,
        truncated: false
      },
      items: [],
      counts: emptyCounts,
      openTruncated: false,
      closedHasMore: false,
      error: `${bot.name} 일감 조회 실패: ${errReason}`
    }
  }

  const openData = openSettled.value
  let closedItems: BotKanbanItem[] = []
  let closedReportedCounts: BoardCounts | null = null
  let closedNextCursor: string | null = null
  let partialError: string | null = null

  if (closedSettled.status === 'fulfilled') {
    const parsedClosed = parseRawPage(bot, closedSettled.value)
    closedItems = parsedClosed.items
    closedReportedCounts = parsedClosed.reportedCounts
    closedNextCursor = parsedClosed.nextCursor
  } else {
    const closedErr = formatErrorMessage(closedSettled.reason)
    closedItems = prevBotItems.filter((it) => !isOpenStatus(it.status))
    partialError =
      closedItems.length > 0
        ? `${bot.name} 완료 일감 갱신 실패 (이전 완료 목록 유지): ${closedErr}`
        : `${bot.name} 완료 일감 조회 실패: ${closedErr}`
  }

  const mergedByUid = new Map<string, BotKanbanItem>()
  for (const item of openData.items) {
    mergedByUid.set(item.uid, item)
  }
  for (const item of closedItems) {
    if (!mergedByUid.has(item.uid)) {
      mergedByUid.set(item.uid, item)
    }
  }

  const mergedItems = [...mergedByUid.values()]
  const fetchedCounts = createEmptyCounts()
  for (const item of mergedItems) {
    addCountByStatus(fetchedCounts, item.status, 1)
  }

  let reportedCounts = openData.reportedCounts
  if (closedReportedCounts) {
    reportedCounts = reportedCounts
      ? mergeMaxCounts(reportedCounts, closedReportedCounts)
      : closedReportedCounts
  }
  if (!reportedCounts && closedSettled.status === 'rejected' && prevBot) {
    reportedCounts = {
      ...fetchedCounts,
      done: Math.max(fetchedCounts.done, prevBot.doneCount),
      canceled: Math.max(fetchedCounts.canceled, prevBot.canceledCount ?? 0)
    }
  }

  const finalCounts = reportedCounts
    ? mergeMaxCounts(reportedCounts, fetchedCounts)
    : fetchedCounts

  const openCount =
    finalCounts.needsYou +
    finalCounts.inProgress +
    finalCounts.waiting +
    finalCounts.planned
  const fetchedOpenCount = mergedItems.filter((it) => isOpenStatus(it.status)).length
  const fetchedClosedCount = mergedItems.length - fetchedOpenCount

  const openTruncated = openData.truncated || openCount > fetchedOpenCount
  const closedHasMore =
    closedNextCursor !== null ||
    finalCounts.done + finalCounts.canceled > fetchedClosedCount

  const summary: BotSummary = {
    id: bot.id,
    name: bot.name,
    openCount,
    needsYouCount: finalCounts.needsYou,
    inProgressCount: finalCounts.inProgress,
    waitingCount: finalCounts.waiting,
    plannedCount: finalCounts.planned,
    doneCount: finalCounts.done,
    canceledCount: finalCounts.canceled,
    truncated: openTruncated
  }

  return {
    summary,
    items: mergedItems,
    counts: finalCounts,
    openTruncated,
    closedHasMore,
    error: partialError
  }
}

export async function fetchLiveBoardSnapshot(
  cliRunner: CliRunner,
  fetchedAt: number,
  previousSnapshot: BoardSnapshot | null = null
): Promise<BoardSnapshot> {
  const cleanPrevious = previousSnapshot && !previousSnapshot.isMock ? previousSnapshot : null
  let botList: unknown
  try {
    botList = await cliRunner(['bot', 'list', '--json'])
  } catch (err) {
    const reason = formatErrorMessage(err)
    if (!cleanPrevious) throw new Error(`봇 목록 조회 실패: ${reason}`)
    return {
      ...cleanPrevious,
      fetchedAt,
      error: `봇 목록 갱신 실패 (이전 보드 유지): ${reason}`
    }
  }

  const rawBots = parseBotRoster(botList)

  const perBotResults = await Promise.all(
    rawBots.map((bot) => fetchSingleBotBoardData(cliRunner, bot, cleanPrevious))
  )

  const bots: BotSummary[] = []
  const allItems: BotKanbanItem[] = []
  const totalCounts = createEmptyCounts()
  const errors: string[] = []
  let anyOpenTruncated = false
  let anyClosedHasMore = false

  for (const result of perBotResults) {
    bots.push(result.summary)
    allItems.push(...result.items)
    addCountsInto(totalCounts, result.counts)
    if (result.openTruncated) anyOpenTruncated = true
    if (result.closedHasMore) anyClosedHasMore = true
    if (result.error) errors.push(result.error)
  }

  allItems.sort((a, b) => b.updatedAt - a.updatedAt || b.number - a.number)

  return {
    fetchedAt,
    bots,
    items: allItems,
    counts: totalCounts,
    truncated: anyOpenTruncated,
    hasMore: anyOpenTruncated || anyClosedHasMore,
    isMock: false,
    error: errors.length > 0 ? errors.join(' | ') : null
  }
}

function normalizeStoredSnapshot(raw: BoardSnapshot, isMockOverride?: boolean): BoardSnapshot {
  const bots: BotSummary[] = raw.bots.map((b) => ({
    ...b,
    plannedCount: typeof b.plannedCount === 'number' ? b.plannedCount : 0,
    canceledCount: typeof b.canceledCount === 'number' ? b.canceledCount : 0,
    truncated: Boolean(b.truncated)
  }))
  const totalCountSum =
    raw.counts.needsYou +
    raw.counts.inProgress +
    raw.counts.waiting +
    raw.counts.planned +
    raw.counts.done +
    raw.counts.canceled
  const openCountSum =
    raw.counts.needsYou +
    raw.counts.inProgress +
    raw.counts.waiting +
    raw.counts.planned
  const openItemsCount = raw.items.filter((it) => isOpenStatus(it.status)).length
  const truncated = Boolean(raw.truncated) || openCountSum > openItemsCount
  const hasMore = Boolean(raw.hasMore) || truncated || totalCountSum > raw.items.length

  return {
    fetchedAt: positiveTimestampOrNull(raw.fetchedAt) ?? 0,
    bots,
    items: raw.items.map((item) => {
      const createdAt = positiveTimestampOrNull(item.createdAt) ?? 0
      const updatedAt = positiveTimestampOrNull(item.updatedAt) ?? createdAt
      return { ...item, createdAt, updatedAt }
    }),
    counts: raw.counts,
    truncated,
    hasMore,
    isMock: isMockOverride ?? Boolean(raw.isMock),
    error: raw.error
  }
}

function isValidSnapshot(value: unknown): value is BoardSnapshot {
  if (!isRecord(value)) return false
  return (
    typeof value.fetchedAt === 'number' &&
    Array.isArray(value.bots) &&
    Array.isArray(value.items) &&
    isRecord(value.counts)
  )
}

export function computeStatusBarState(snapshot: BoardSnapshot): StatusBarState {
  const { needsYou, inProgress, waiting } = snapshot.counts
  const mockPrefix = snapshot.isMock ? '[Mock] ' : ''
  const text = `${mockPrefix}Bots: 진행 ${inProgress} · 결재 ${needsYou} · 대기 ${waiting}`

  let tone: StatusBarTone = 'neutral'
  if (needsYou > 0) {
    tone = 'warning'
  } else if (inProgress > 0) {
    tone = 'accent'
  }

  const tooltip = `${snapshot.isMock ? '[모의 데이터] ' : ''}봇 일감: 결재 필요 ${needsYou}건 · 진행 중 ${inProgress}건 · 대기 ${waiting}건 · 클릭하여 넓은 탭 열기 및 새로고침`

  return {
    id: STATUS_BAR_ID,
    text,
    tone,
    tooltip
  }
}

export function formatRefreshSummary(snapshot: BoardSnapshot): string {
  const { needsYou, inProgress, waiting, planned, done } = snapshot.counts
  return `봇 칸반 새로고침 완료: 결재 필요 ${needsYou}건 · 진행 중 ${inProgress}건 · 대기/예정 ${waiting + planned}건 · 완료 ${done}건`
}

function resolveBoardFilePath(): string {
  if (!import.meta.url?.startsWith('file:')) {
    throw new Error('봇 칸반 템플릿 경로를 확인할 수 없습니다.')
  }
  const boardPath = fileURLToPath(new URL('../board.bot-kanban', import.meta.url))
  if (!existsSync(boardPath)) throw new Error('봇 칸반 템플릿(board.bot-kanban)을 찾을 수 없습니다.')
  return boardPath
}

export function resolveBoardPluginKey(boardPath: string, userDataPath = process.env.ORCA_USER_DATA_PATH): string {
  if (userDataPath) {
    const pluginsDir = join(userDataPath, 'plugins')
    if (existsSync(pluginsDir)) {
      // Orca installs Git and folder plugins under plugins/<publisher.id>/<content hash>.
      const [key, hash, ...rest] = relative(
        realpathSync(pluginsDir),
        dirname(realpathSync(boardPath))
      ).split(sep)
      if (/^[a-z0-9-]+\.bot-kanban$/.test(key) && /^[a-f0-9]{64}$/.test(hash) && rest.length === 0) {
        return key
      }
    }
  }
  return 'local.bot-kanban'
}

export function createWorkerController(options: WorkerOptions = {}): {
  activate: (orca: OrcaWorkerApi) => void
  deactivate: () => void
} {
  const now = options.now ?? (() => Date.now())
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS
  const setTimer = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms))
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle))
  const injectedRunner = options.cliRunner
  let defaultRunner: CliRunner | null = null

  let cachedMemorySnapshot: BoardSnapshot | null = null
  let inFlightRefresh: Promise<BoardSnapshot> | null = null
  let lastRefreshStartedAt = -Infinity
  let pendingTrailingRefresh = false
  let trailingTimer: TimerHandle | null = null
  let disposed = false
  let activationId = 0

  function getRunner(): CliRunner {
    if (injectedRunner) return injectedRunner
    if (!defaultRunner) {
      defaultRunner = createExecFileCliRunner()
    }
    return defaultRunner
  }

  async function openBoardTab(): Promise<BoardOpenResult> {
    try {
      const boardPath = resolveBoardFilePath()
      const pluginKey = resolveBoardPluginKey(boardPath)
      await getRunner()(['plugin', 'open', pluginKey, '--editor', boardPath, '--json'])
      return { opened: true, error: null }
    } catch (err) {
      return { opened: false, error: truncateText(formatErrorMessage(err)) }
    }
  }

  function cancelTrailingTimer(): void {
    if (trailingTimer !== null) {
      clearTimer(trailingTimer)
      trailingTimer = null
    }
  }

  async function syncStatusBar(orca: OrcaWorkerApi, snapshot: BoardSnapshot): Promise<void> {
    if (!orca.host.has('statusBar.update')) return
    const bar = computeStatusBarState(snapshot)
    try {
      await orca.host.call('statusBar.update', bar)
    } catch (err) {
      orca.log(`statusBar.update failed: ${formatErrorMessage(err)}`)
    }
  }

  async function readStorage(orca: OrcaWorkerApi, key: string): Promise<unknown> {
    try {
      return await orca.storage.get(key)
    } catch (err) {
      orca.log(`storage.get (${key}) failed: ${truncateText(formatErrorMessage(err))}`)
      return undefined
    }
  }

  async function publishSnapshot(
    orca: OrcaWorkerApi,
    snapshot: BoardSnapshot,
    broadcast: boolean,
    myActivationId: number
  ): Promise<void> {
    if (disposed || activationId !== myActivationId) return
    cachedMemorySnapshot = snapshot
    try {
      await orca.storage.set(SNAPSHOT_KEY, snapshot)
    } catch (err) {
      orca.log(`storage.set (${SNAPSHOT_KEY}) failed: ${truncateText(formatErrorMessage(err))}`)
    }

    if (disposed || activationId !== myActivationId) return
    if (broadcast) {
      try {
        orca.panels.post('board.updated', snapshot)
      } catch (err) {
        orca.log(`board.updated failed: ${truncateText(formatErrorMessage(err))}`)
      }
    }
    await syncStatusBar(orca, snapshot)
  }

  function refreshInBackground(orca: OrcaWorkerApi): void {
    void loadOrRefresh(orca, { force: true, broadcast: true }).catch((err) => {
      orca.log(`board refresh failed: ${truncateText(formatErrorMessage(err))}`)
    })
  }

  function scheduleTrailingRefresh(
    orca: OrcaWorkerApi,
    myActivationId: number,
    delayMs: number
  ): void {
    if (disposed || activationId !== myActivationId) return
    if (trailingTimer !== null) return
    const waitMs = Math.max(0, delayMs)
    trailingTimer = setTimer(() => {
      trailingTimer = null
      if (disposed || activationId !== myActivationId || !pendingTrailingRefresh) return
      if (inFlightRefresh !== null) return
      pendingTrailingRefresh = false
      refreshInBackground(orca)
    }, waitMs)
  }

  async function getLastGoodSnapshot(orca: OrcaWorkerApi): Promise<BoardSnapshot | null> {
    if (cachedMemorySnapshot && !cachedMemorySnapshot.isMock) {
      return cachedMemorySnapshot
    }
    const stored = await readStorage(orca, SNAPSHOT_KEY)
    if (isValidSnapshot(stored)) {
      const normalized = normalizeStoredSnapshot(stored)
      if (!normalized.isMock) return normalized
    }
    return null
  }

  async function loadOrRefresh(
    orca: OrcaWorkerApi,
    opts: { force: boolean; broadcast: boolean }
  ): Promise<BoardSnapshot> {
    const myActivationId = activationId

    if (!opts.force && inFlightRefresh !== null) {
      return inFlightRefresh
    }

    if (opts.force && inFlightRefresh !== null) {
      try {
        await inFlightRefresh
      } catch {
        // Proceed to forced refresh after prior in-flight settles.
      }
      if (disposed || activationId !== myActivationId) {
        return cachedMemorySnapshot ?? createEmptySnapshot(now())
      }
      // The leading refresh's trailing path or another forced caller may have
      // already started the follow-up while we were waiting.
      if (inFlightRefresh !== null) return inFlightRefresh
    }

    if (
      !opts.force &&
      cachedMemorySnapshot !== null &&
      now() - cachedMemorySnapshot.fetchedAt < CACHE_TTL_MS
    ) {
      return cachedMemorySnapshot
    }

    lastRefreshStartedAt = now()
    pendingTrailingRefresh = false
    cancelTrailingTimer()

    const refreshPromise = (async (): Promise<BoardSnapshot> => {
      if (!injectedRunner) {
        const mockMode = await readStorage(orca, MOCK_MODE_KEY)
        if (mockMode === true) {
          const seededMock = await readStorage(orca, MOCK_SNAPSHOT_KEY)
          if (isValidSnapshot(seededMock)) {
            const normalizedMock = normalizeStoredSnapshot(seededMock, true)
            await publishSnapshot(orca, normalizedMock, opts.broadcast, myActivationId)
            return normalizedMock
          }
        }
      }

      const ts = now()
      const previous = await getLastGoodSnapshot(orca)
      let snapshot: BoardSnapshot

      try {
        snapshot = await fetchLiveBoardSnapshot(getRunner(), ts, previous)
      } catch (err) {
        const message = formatErrorMessage(err)
        if (previous) {
          snapshot = {
            ...previous,
            error: `데이터 갱신 실패 (이전 스냅샷 유지): ${message}`
          }
        } else if (!injectedRunner) {
          const fallbackMock = await readStorage(orca, MOCK_SNAPSHOT_KEY)
          if (isValidSnapshot(fallbackMock)) {
            snapshot = {
              ...normalizeStoredSnapshot(fallbackMock, true),
              error: message
            }
          } else {
            snapshot = createEmptySnapshot(ts, message)
          }
        } else {
          snapshot = createEmptySnapshot(ts, message)
        }
      }

      await publishSnapshot(orca, snapshot, opts.broadcast, myActivationId)
      return snapshot
    })()

    inFlightRefresh = refreshPromise

    try {
      return await refreshPromise
    } finally {
      if (inFlightRefresh === refreshPromise) {
        inFlightRefresh = null
      }
      if (
        !disposed &&
        activationId === myActivationId &&
        pendingTrailingRefresh &&
        inFlightRefresh === null
      ) {
        const elapsed = now() - lastRefreshStartedAt
        if (elapsed >= debounceMs) {
          pendingTrailingRefresh = false
          cancelTrailingTimer()
          refreshInBackground(orca)
        } else {
          scheduleTrailingRefresh(orca, myActivationId, debounceMs - elapsed)
        }
      }
    }
  }

  async function handleLiveEvent(orca: OrcaWorkerApi): Promise<void> {
    if (disposed) return
    const myActivationId = activationId

    if (inFlightRefresh !== null) {
      pendingTrailingRefresh = true
      return
    }

    const current = now()
    const elapsed = current - lastRefreshStartedAt
    if (elapsed < debounceMs) {
      pendingTrailingRefresh = true
      scheduleTrailingRefresh(orca, myActivationId, debounceMs - elapsed)
      return
    }

    await loadOrRefresh(orca, { force: true, broadcast: true })
  }

  function activate(orca: OrcaWorkerApi): void {
    cancelTrailingTimer()
    activationId += 1
    disposed = false
    cachedMemorySnapshot = null
    inFlightRefresh = null
    lastRefreshStartedAt = -Infinity
    pendingTrailingRefresh = false

    orca.panels.handle('board.get', async (input) => {
      const force = Boolean(input?.force)
      return loadOrRefresh(orca, { force, broadcast: force })
    })
    orca.panels.handle('board.openTab', openBoardTab)

    orca.commands.register(COMMAND_REFRESH, async () => {
      const snapshot = await loadOrRefresh(orca, { force: true, broadcast: true })
      return formatRefreshSummary(snapshot)
    })
    orca.commands.register(COMMAND_OPEN_BOARD, async () => {
      refreshInBackground(orca)
      const result = await openBoardTab()
      if (!result.opened) throw new Error(result.error ?? '넓은 탭을 열지 못했습니다.')
      return '넓은 탭으로 봇 칸반을 열었습니다.'
    })

    orca.events.on('agent.status.changed', () => handleLiveEvent(orca))

    // Explicitly prime snapshot & status bar on worker activation (n7).
    refreshInBackground(orca)
  }

  function deactivate(): void {
    disposed = true
    activationId += 1
    pendingTrailingRefresh = false
    cancelTrailingTimer()
    inFlightRefresh = null
  }

  return { activate, deactivate }
}

const defaultController = createWorkerController()

export default function activate(orca: OrcaWorkerApi): void {
  defaultController.activate(orca)
}

export function deactivate(): void {
  defaultController.deactivate()
}
