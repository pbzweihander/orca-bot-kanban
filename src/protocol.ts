// Shared worker contract for the sidebar and editor.

export type BotItemStatus =
  | 'needs-you'
  | 'in-progress'
  | 'waiting'
  | 'planned'
  | 'done'
  | 'canceled'

export type BotKanbanItem = {
  uid: string
  number: number
  botId: string
  botName: string
  title: string
  status: BotItemStatus
  doneMeans: string | null
  waitText: string | null
  questionText: string | null
  updatedAt: number
  createdAt: number
}

export type BotSummary = {
  id: string
  name: string
  openCount: number
  needsYouCount: number
  inProgressCount: number
  waitingCount: number
  plannedCount: number
  doneCount: number
  canceledCount: number
  truncated: boolean
}

export type BoardCounts = {
  needsYou: number
  inProgress: number
  waiting: number
  planned: number
  done: number
  canceled: number
}

export type BoardSnapshot = {
  fetchedAt: number
  bots: BotSummary[]
  items: BotKanbanItem[]
  counts: BoardCounts
  truncated: boolean
  hasMore: boolean
  isMock: boolean
  error: string | null
}

export type BoardGetInput = {
  force?: boolean
}

export type BoardOpenResult = {
  opened: boolean
  error: string | null
}

export function createEmptyCounts(): BoardCounts {
  return {
    needsYou: 0,
    inProgress: 0,
    waiting: 0,
    planned: 0,
    done: 0,
    canceled: 0
  }
}

export function createEmptySnapshot(
  fetchedAt = 0,
  error: string | null = null
): BoardSnapshot {
  return {
    fetchedAt,
    bots: [],
    items: [],
    counts: createEmptyCounts(),
    truncated: false,
    hasMore: false,
    isMock: false,
    error
  }
}

declare module 'orca' {
  interface PluginRequests {
    /** Fetches the aggregated bot Kanban board snapshot. */
    'board.get': { input: BoardGetInput | undefined; output: BoardSnapshot }
    'board.openTab': { input?: Record<string, never>; output: BoardOpenResult }
  }
  interface PluginPanelEvents {
    /** Broadcasts a refreshed snapshot to all open panels and editors. */
    'board.updated': BoardSnapshot
  }
}
