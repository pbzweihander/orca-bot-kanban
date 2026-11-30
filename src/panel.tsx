import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  derived,
  EmptyState,
  Heading,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  update,
  type PanelContext,
  type Tone
} from 'orca'
import {
  createEmptyCounts,
  type BoardCounts,
  type BoardSnapshot,
  type BotItemStatus,
  type BotKanbanItem
} from './protocol'

export type KanbanTab = 'all' | 'needs-you' | 'in-progress' | 'waiting' | 'done'

type GroupedLanes = {
  needsYou: BotKanbanItem[]
  inProgress: BotKanbanItem[]
  waitingPlanned: BotKanbanItem[]
  doneClosed: BotKanbanItem[]
}

type LaneMoreCounts = {
  needsYou: number
  inProgress: number
  waitingPlanned: number
  doneClosed: number
}

const BOT_STYLES: readonly { dot: string; tone: Tone }[] = [
  { dot: '🔴', tone: 'danger' },
  { dot: '🔵', tone: 'accent' },
  { dot: '🟢', tone: 'success' },
  { dot: '🟣', tone: 'neutral' },
  { dot: '🟡', tone: 'warning' },
  { dot: '🩵', tone: 'accent' },
  { dot: '🩷', tone: 'danger' },
  { dot: '🟠', tone: 'warning' },
  { dot: '🔷', tone: 'accent' },
  { dot: '🟩', tone: 'success' }
]

// Keep the hash and probing order in sync with the standalone editor.
function assignBotPaletteIndex(names: ReadonlyMap<string, string>): Map<string, number> {
  const indices = new Map<string, number>()
  const used = new Set<number>()
  const slots = BOT_STYLES.length
  for (const id of [...names.keys()].sort()) {
    const name = names.get(id) ?? ''
    let hash = 2166136261
    for (let i = 0; i < name.length; i++) {
      hash = Math.imul(hash ^ name.charCodeAt(i), 16777619)
    }
    let index = (hash >>> 0) % slots
    while (used.size < slots && used.has(index)) {
      index = (index + 1) % slots
    }
    indices.set(id, index)
    used.add(index)
  }
  return indices
}

const snapshotAtom = atom<BoardSnapshot | null>(null)
const pendingRefreshCountAtom = atom<number>(0)
const isRefreshingAtom = derived<boolean>(() => read(pendingRefreshCountAtom) > 0)
const requestErrorAtom = atom<string | null>(null)
const openTabErrorAtom = atom<string | null>(null)
const openingTabAtom = atom(false)
const selectedBotAtom = atom<string>('selectedBot', 'all', { persist: 'plugin' })
const activeTabAtom = atom<KanbanTab>('activeTab', 'all', { persist: 'plugin' })

const botPaletteAtom = derived(() => {
  const snap = read(snapshotAtom)
  const names = new Map(snap?.bots.map((bot) => [bot.id, bot.name] as const))
  for (const item of snap?.items ?? []) {
    if (!names.has(item.botId)) names.set(item.botId, item.botName)
  }
  return assignBotPaletteIndex(names)
})

const botSelectOptionsAtom = derived(() => {
  const snap = read(snapshotAtom)
  const selected = read(selectedBotAtom)
  const options: { value: string; label: string }[] = [{ value: 'all', label: '전체 봇' }]

  if (!snap) {
    if (selected !== 'all') {
      options.push({ value: selected, label: selected })
    }
    return options
  }

  const seen = new Set<string>(['all'])
  for (const bot of snap.bots) {
    if (seen.has(bot.id)) continue
    seen.add(bot.id)
    const countSuffix =
      bot.needsYouCount > 0
        ? ` (열림 ${bot.openCount} · 결재 ${bot.needsYouCount})`
        : ` (열림 ${bot.openCount})`
    options.push({
      value: bot.id,
      label: `${bot.name}${countSuffix}`
    })
  }

  for (const item of snap.items) {
    if (seen.has(item.botId)) continue
    seen.add(item.botId)
    options.push({ value: item.botId, label: item.botName })
  }

  if (!seen.has(selected)) {
    options.push({ value: selected, label: selected })
  }

  return options
})

const filteredItemsAtom = derived<BotKanbanItem[]>(() => {
  const snap = read(snapshotAtom)
  if (!snap) return []
  const selectedBot = read(selectedBotAtom)
  if (selectedBot === 'all') return snap.items
  return snap.items.filter(
    (item) => item.botId === selectedBot || item.botName === selectedBot
  )
})

const groupedLanesAtom = derived<GroupedLanes>(() => {
  const items = read(filteredItemsAtom)
  const lanes: GroupedLanes = {
    needsYou: [],
    inProgress: [],
    waitingPlanned: [],
    doneClosed: []
  }

  for (const item of items) {
    switch (item.status) {
      case 'needs-you':
        lanes.needsYou.push(item)
        break
      case 'in-progress':
        lanes.inProgress.push(item)
        break
      case 'waiting':
      case 'planned':
        lanes.waitingPlanned.push(item)
        break
      case 'done':
      case 'canceled':
        lanes.doneClosed.push(item)
        break
    }
  }

  return lanes
})

const activeCountsAtom = derived<BoardCounts>(() => {
  const snap = read(snapshotAtom)
  if (!snap) return createEmptyCounts()
  const selectedBot = read(selectedBotAtom)
  if (selectedBot === 'all') return snap.counts

  const matchedBot = snap.bots.find(
    (b) => b.id === selectedBot || b.name === selectedBot
  )
  if (matchedBot) {
    return {
      needsYou: matchedBot.needsYouCount,
      inProgress: matchedBot.inProgressCount,
      waiting: matchedBot.waitingCount,
      planned: matchedBot.plannedCount ?? 0,
      done: matchedBot.doneCount,
      canceled: matchedBot.canceledCount ?? 0
    }
  }

  const fallback = createEmptyCounts()
  for (const item of read(filteredItemsAtom)) {
    switch (item.status) {
      case 'needs-you':
        fallback.needsYou += 1
        break
      case 'in-progress':
        fallback.inProgress += 1
        break
      case 'waiting':
        fallback.waiting += 1
        break
      case 'planned':
        fallback.planned += 1
        break
      case 'done':
        fallback.done += 1
        break
      case 'canceled':
        fallback.canceled += 1
        break
    }
  }
  return fallback
})

const laneMoreCountsAtom = derived<LaneMoreCounts>(() => {
  const counts = read(activeCountsAtom)
  const lanes = read(groupedLanesAtom)
  return {
    needsYou: Math.max(0, counts.needsYou - lanes.needsYou.length),
    inProgress: Math.max(0, counts.inProgress - lanes.inProgress.length),
    waitingPlanned: Math.max(
      0,
      counts.waiting + counts.planned - lanes.waitingPlanned.length
    ),
    doneClosed: Math.max(0, counts.done + counts.canceled - lanes.doneClosed.length)
  }
})

async function refreshBoard(force: boolean): Promise<void> {
  update(pendingRefreshCountAtom, (n) => n + 1)
  set(requestErrorAtom, null)
  try {
    const next = await plugin.request('board.get', force ? { force: true } : undefined)
    set(snapshotAtom, next)
  } catch (err) {
    const message = err instanceof Error ? err.message : '보드 데이터를 불러오지 못했습니다.'
    set(requestErrorAtom, message)
  } finally {
    update(pendingRefreshCountAtom, (n) => Math.max(0, n - 1))
  }
}

async function openWideBoard(): Promise<void> {
  set(openTabErrorAtom, null)
  set(openingTabAtom, true)
  try {
    const answer = await plugin.request('board.openTab')
    if (!answer.opened) {
      set(openTabErrorAtom, answer.error ?? '넓은 탭을 열지 못했습니다.')
    }
  } catch (err) {
    set(openTabErrorAtom, err instanceof Error ? err.message : '넓은 탭을 열지 못했습니다.')
  } finally {
    set(openingTabAtom, false)
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('board.updated', (payload) => {
      set(snapshotAtom, payload)
      set(requestErrorAtom, null)
    })
  )
  void refreshBoard(false)
}

function statusTone(status: BotItemStatus): Tone {
  switch (status) {
    case 'needs-you':
      return 'warning'
    case 'in-progress':
      return 'accent'
    case 'waiting':
      return 'neutral'
    case 'planned':
      return 'neutral'
    case 'done':
      return 'success'
    case 'canceled':
      return 'danger'
  }
}

function statusLabel(status: BotItemStatus): string {
  switch (status) {
    case 'needs-you':
      return '결재/확인 필요'
    case 'in-progress':
      return '진행 중'
    case 'waiting':
      return '대기'
    case 'planned':
      return '예정'
    case 'done':
      return '완료'
    case 'canceled':
      return '취소됨'
  }
}

function renderItemCard(item: BotKanbanItem) {
  const isNeedsYou = item.status === 'needs-you'
  const botStyle = BOT_STYLES[read(botPaletteAtom).get(item.botId) ?? 0]
  return (
    <Box
      key={item.uid}
      padding="sm"
      border={isNeedsYou ? 'warning' : true}
      radius="md"
      background={isNeedsYou ? 'warning' : 'card'}
      gap="xs"
    >
      <Text weight="semibold" size="sm">
        {`[#${item.number}] ${item.title}`}
      </Text>

      <Row justify="between" align="center" wrap gap="xs">
        <Row gap="xs" align="center" wrap>
          <Badge tone={botStyle.tone}>{botStyle.dot} {item.botName}</Badge>
          <Badge tone={statusTone(item.status)}>{statusLabel(item.status)}</Badge>
        </Row>
        {item.updatedAt > 0 ? (
          <Text size="xs" muted>
            <RelativeTime at={item.updatedAt} format="short" muted />
          </Text>
        ) : null}
      </Row>

      {item.questionText ? (
        <Callout tone="warning" icon="bell" title="확인 질문">
          <Text size="xs">{item.questionText}</Text>
        </Callout>
      ) : null}

      {item.waitText ? (
        <Text size="xs" tone="accent">
          {`대기: ${item.waitText}`}
        </Text>
      ) : null}

      {item.doneMeans ? (
        <Text size="xs" muted truncate>
          {`완료 기준: ${item.doneMeans}`}
        </Text>
      ) : null}
    </Box>
  )
}

function renderLaneSection(
  title: string,
  subtitle: string,
  tone: Tone,
  items: readonly BotKanbanItem[],
  moreCount: number
) {
  return (
    <Card title={title} description={subtitle}>
      <Stack gap="xs">
        <Row justify="between" align="center" wrap gap="xs">
          <Text size="xs" muted>
            일감 수
          </Text>
          <Row gap="xs" align="center" wrap>
            <Badge tone={tone}>{`${items.length}건`}</Badge>
            {moreCount > 0 ? (
              <Badge tone={tone}>{`+${moreCount} more`}</Badge>
            ) : null}
          </Row>
        </Row>
        {items.length === 0 && moreCount === 0 ? (
          <Text size="xs" muted>
            해당 상태의 일감이 없습니다.
          </Text>
        ) : (
          <Stack gap="xs">
            {items.map((item) => renderItemCard(item))}
            {moreCount > 0 ? (
              <Text size="xs" muted>
                {`추가 항목 +${moreCount} more (최근 항목만 표시됨)`}
              </Text>
            ) : null}
          </Stack>
        )}
      </Stack>
    </Card>
  )
}

function renderSingleLaneList(
  emptyTitle: string,
  items: readonly BotKanbanItem[],
  moreCount: number
) {
  if (items.length === 0 && moreCount === 0) {
    return (
      <EmptyState
        icon="blocks"
        title={emptyTitle}
        description="선택한 필터에 해당하는 일감이 없습니다."
      />
    )
  }
  return (
    <Stack gap="xs">
      {items.map((item) => renderItemCard(item))}
      {moreCount > 0 ? (
        <Row justify="between" align="center" wrap gap="xs">
          <Text size="xs" muted>
            최근 항목 이후 추가 일감이 있습니다.
          </Text>
          <Badge tone="neutral">{`+${moreCount} more`}</Badge>
        </Row>
      ) : null}
    </Stack>
  )
}

function formatTabLabel(base: string, shownCount: number, moreCount: number): string {
  return moreCount > 0
    ? `${base} (${shownCount} · +${moreCount} more)`
    : `${base} (${shownCount})`
}

export default function Panel() {
  const snapshot = read(snapshotAtom)
  const isRefreshing = read(isRefreshingAtom)
  const requestError = read(requestErrorAtom)
  const openTabError = read(openTabErrorAtom)
  const openingTab = read(openingTabAtom)
  const selectedBot = read(selectedBotAtom)
  const activeTab = read(activeTabAtom)
  const botOptions = read(botSelectOptionsAtom)
  const filteredItems = read(filteredItemsAtom)
  const lanes = read(groupedLanesAtom)
  const activeCounts = read(activeCountsAtom)
  const moreCounts = read(laneMoreCountsAtom)

  if (!snapshot) {
    return (
      <Stack gap="md">
        <Row justify="between" align="center">
          <Heading level={2}>봇 칸반</Heading>
          {!requestError ? (
            <Spinner label="봇 일감 불러오는 중" />
          ) : null}
        </Row>
        {requestError ? (
          <Callout tone="danger" icon="error" title="불러오기 실패">
            <Stack gap="xs">
              <Text size="xs">{requestError}</Text>
              <Button size="xs" icon="refresh" onPress={() => void refreshBoard(true)}>
                다시 시도
              </Button>
            </Stack>
          </Callout>
        ) : (
          <Text size="xs" muted>
            봇 일감을 불러오고 있습니다...
          </Text>
        )}
      </Stack>
    )
  }

  const combinedError = requestError ?? snapshot.error
  const totalMore =
    moreCounts.needsYou +
    moreCounts.inProgress +
    moreCounts.waitingPlanned +
    moreCounts.doneClosed

  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Row justify="between" align="center" wrap gap="xs">
          <Row gap="xs" align="center" wrap>
            <Heading level={2}>봇 칸반</Heading>
            {snapshot.isMock ? (
              <Badge tone="warning">모의 데이터 (Mock)</Badge>
            ) : null}
          </Row>
          <Row gap="xs" align="center" wrap>
            <Button
              size="xs"
              variant="outline"
              icon="refresh"
              disabled={isRefreshing}
              onPress={() => void refreshBoard(true)}
            >
              새로고침
            </Button>
            <Button
              size="xs"
              variant="outline"
              icon="expand"
              tooltip="orca-bot-kanban 워크스페이스에서 넓은 보드를 엽니다. 현재 워크스페이스에서 열려면 탭바 + 메뉴의 ‘봇 칸반 보드’를 선택하세요."
              disabled={openingTab}
              onPress={() => void openWideBoard()}
            >
              넓은 탭
            </Button>
          </Row>
        </Row>
        <Row justify="between" align="center" wrap gap="xs">
          <Row gap="xs" align="center" wrap>
            <Badge tone={activeCounts.needsYou > 0 ? 'warning' : 'neutral'}>
              {`결재 ${activeCounts.needsYou}`}
            </Badge>
            <Badge tone={activeCounts.inProgress > 0 ? 'accent' : 'neutral'}>
              {`진행 ${activeCounts.inProgress}`}
            </Badge>
            <Badge tone="neutral">
              {`대기 ${activeCounts.waiting + activeCounts.planned}`}
            </Badge>
            <Badge tone="neutral">
              {`완료 ${activeCounts.done + activeCounts.canceled}`}
            </Badge>
          </Row>
          {snapshot.fetchedAt > 0 ? (
            <Text size="xs" muted>
              갱신 <RelativeTime at={snapshot.fetchedAt} format="short" muted />
            </Text>
          ) : null}
        </Row>
      </Stack>

      {openTabError ? (
        <Callout tone="danger" icon="error" title="넓은 탭 열기 실패">
          <Text size="xs">{openTabError}</Text>
        </Callout>
      ) : null}

      {combinedError ? (
        <Callout tone="danger" icon="warning" title="일부 데이터 조회 경고">
          <Text size="xs">{combinedError}</Text>
        </Callout>
      ) : null}

      {snapshot.truncated ? (
        <Callout tone="warning" icon="info" title="열린 일감 페이지 상한 도달">
          <Text size="xs">
            열린 일감이 페이지 조회 상한을 초과하여 일부 항목이 축약되었습니다. 각 레인의 +N more 표시를 확인하세요.
          </Text>
        </Callout>
      ) : null}

      <Stack gap="sm">
        <Row gap="xs" align="center" wrap>
          <Badge tone="neutral">{`${filteredItems.length}건 표시`}</Badge>
          {totalMore > 0 ? (
            <Badge tone="neutral">{`+${totalMore} more`}</Badge>
          ) : null}
        </Row>

        <Select
          label="봇 필터"
          value={selectedBot}
          options={botOptions}
          onChange={(value) => set(selectedBotAtom, value)}
        />

        <Tabs
          label="칸반 보기"
          value={activeTab}
          onChange={(value) => set(activeTabAtom, value as KanbanTab)}
        >
          <Tab value="all" label={formatTabLabel('전체 보드', filteredItems.length, totalMore)}>
            {filteredItems.length === 0 && totalMore === 0 ? (
              <EmptyState
                icon="blocks"
                title="등록된 일감이 없습니다"
                description="표시할 봇 일감이 아직 없거나 필터 조건과 일치하는 항목이 없습니다."
              />
            ) : (
              <Stack gap="sm">
                {renderLaneSection(
                  'Needs You',
                  '결재/확인 필요',
                  statusTone('needs-you'),
                  lanes.needsYou,
                  moreCounts.needsYou
                )}
                {renderLaneSection(
                  'In Progress',
                  '진행 중',
                  statusTone('in-progress'),
                  lanes.inProgress,
                  moreCounts.inProgress
                )}
                {renderLaneSection(
                  'Waiting / Planned',
                  '대기 / 예정',
                  statusTone('waiting'),
                  lanes.waitingPlanned,
                  moreCounts.waitingPlanned
                )}
                {renderLaneSection(
                  'Done / Closed',
                  '완료 / 종료',
                  statusTone('done'),
                  lanes.doneClosed,
                  moreCounts.doneClosed
                )}
              </Stack>
            )}
          </Tab>

          <Tab
            value="needs-you"
            label={formatTabLabel('Needs You', lanes.needsYou.length, moreCounts.needsYou)}
          >
            {renderSingleLaneList(
              '결재/확인 필요 일감이 없습니다',
              lanes.needsYou,
              moreCounts.needsYou
            )}
          </Tab>

          <Tab
            value="in-progress"
            label={formatTabLabel(
              'In Progress',
              lanes.inProgress.length,
              moreCounts.inProgress
            )}
          >
            {renderSingleLaneList(
              '진행 중인 일감이 없습니다',
              lanes.inProgress,
              moreCounts.inProgress
            )}
          </Tab>

          <Tab
            value="waiting"
            label={formatTabLabel(
              'Waiting',
              lanes.waitingPlanned.length,
              moreCounts.waitingPlanned
            )}
          >
            {renderSingleLaneList(
              '대기/예정 일감이 없습니다',
              lanes.waitingPlanned,
              moreCounts.waitingPlanned
            )}
          </Tab>

          <Tab
            value="done"
            label={formatTabLabel('Done', lanes.doneClosed.length, moreCounts.doneClosed)}
          >
            {renderSingleLaneList(
              '완료/종료된 일감이 없습니다',
              lanes.doneClosed,
              moreCounts.doneClosed
            )}
          </Tab>
        </Tabs>
      </Stack>
    </Stack>
  )
}
