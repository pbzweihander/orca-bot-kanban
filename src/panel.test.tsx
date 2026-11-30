import { afterEach, assert, hostError, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panelModule from './panel'
import { createEmptySnapshot, type BoardSnapshot } from './protocol'

const NOW = 1795760000000

function makeSampleSnapshot(overrides: Partial<BoardSnapshot> = {}): BoardSnapshot {
  return {
    fetchedAt: NOW,
    bots: [
      {
        id: 'bot-planning',
        name: 'Planning Bot',
        openCount: 2,
        needsYouCount: 1,
        inProgressCount: 0,
        waitingCount: 1,
        plannedCount: 0,
        doneCount: 14,
        canceledCount: 0,
        truncated: false
      },
      {
        id: 'bot-build',
        name: 'Build Bot',
        openCount: 1,
        needsYouCount: 0,
        inProgressCount: 1,
        waitingCount: 0,
        plannedCount: 0,
        doneCount: 2,
        canceledCount: 0,
        truncated: false
      },
      {
        id: 'bot-review',
        name: 'Review Bot',
        openCount: 1,
        needsYouCount: 0,
        inProgressCount: 0,
        waitingCount: 0,
        plannedCount: 1,
        doneCount: 9,
        canceledCount: 0,
        truncated: false
      }
    ],
    items: [
      {
        uid: 'u-70',
        number: 70,
        botId: 'bot-planning',
        botName: 'Planning Bot',
        title: '플러그인 로드 승인 요청',
        status: 'needs-you',
        doneMeans: '소유자 승인 확인',
        waitText: null,
        questionText: '검증 완료 후 로컬 개발 모드로 로드할까요?',
        updatedAt: NOW - 10_000,
        createdAt: NOW - 100_000
      },
      {
        uid: 'u-64',
        number: 64,
        botId: 'bot-build',
        botName: 'Build Bot',
        title: '봇 칸반 패널 구현',
        status: 'in-progress',
        doneMeans: '모든 검증 명령 통과',
        waitText: null,
        questionText: null,
        updatedAt: NOW - 20_000,
        createdAt: NOW - 200_000
      },
      {
        uid: 'u-63',
        number: 63,
        botId: 'bot-planning',
        botName: 'Planning Bot',
        title: '리뷰 결과 수합 대기',
        status: 'waiting',
        doneMeans: '리뷰 승인 후 병합 준비',
        waitText: '교차 모델 코드 리뷰 완료 대기',
        questionText: null,
        updatedAt: NOW - 30_000,
        createdAt: NOW - 300_000
      },
      {
        uid: 'u-62',
        number: 62,
        botId: 'bot-review',
        botName: 'Review Bot',
        title: '권한 지문 및 컴포넌트 규격 점검',
        status: 'planned',
        doneMeans: null,
        waitText: null,
        questionText: null,
        updatedAt: NOW - 40_000,
        createdAt: NOW - 400_000
      },
      {
        uid: 'u-59',
        number: 59,
        botId: 'bot-review',
        botName: 'Review Bot',
        title: '이전 릴리스 검증 완료',
        status: 'done',
        doneMeans: '테스트 통과',
        waitText: null,
        questionText: null,
        updatedAt: NOW - 90_000,
        createdAt: NOW - 900_000
      }
    ],
    counts: {
      needsYou: 1,
      inProgress: 1,
      waiting: 1,
      planned: 1,
      done: 25,
      canceled: 0
    },
    truncated: false,
    hasMore: true,
    isMock: false,
    error: null,
    ...overrides
  }
}

let view: TestPanel | undefined
afterEach(async () => {
  if (view) {
    await view.unmount()
    view = undefined
  }
})

test('renders the Bot Kanban heading, mock badge, and lanes', async () => {
  const snapshot = makeSampleSnapshot({ isMock: true, truncated: true })
  const host = mockHost({
    requests: {
      'board.get': () => snapshot
    }
  })

  view = await mount(panelModule, { host })

  assert.ok(view.find({ text: '봇 칸반' }))
  assert.ok(view.find({ text: '모의 데이터 (Mock)' }))
  assert.ok(view.find({ text: /열린 일감이 페이지 조회 상한을 초과/ }))

  // +N more badge when global done count (25) exceeds fetched closed items (1) -> +24 more (M1)
  assert.ok(view.find({ text: '+24 more' }))

  // Kanban item details
  assert.ok(view.find({ text: '[#70] 플러그인 로드 승인 요청' }))
  assert.ok(view.find({ text: '검증 완료 후 로컬 개발 모드로 로드할까요?' }))
  assert.ok(view.find({ text: '대기: 교차 모델 코드 리뷰 완료 대기' }))
  assert.ok(view.find({ text: '완료 기준: 모든 검증 명령 통과' }))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('probes all ten bot badge slots and keeps assignments through filtering and reordered updates', async () => {
  const sample = makeSampleSnapshot()
  // These names all hash to slot zero. The eleventh bot must reuse its starting slot.
  const names = ['Bot 0', 'Bot 17', 'Bot 20', 'Bot 44', 'Bot 64', 'Bot 75',
    'Bot 93', 'Bot 99', 'Bot 107', 'Bot 112', 'Bot 121']
  const ids = names.map((_, index) => String(index).padStart(2, '0'))
  const snapshot = makeSampleSnapshot({
    bots: names.slice(0, 10).map((name, index) => ({ ...sample.bots[0], id: ids[index], name })),
    items: names.map((botName, index) => ({
      ...sample.items[0],
      uid: ids[index],
      number: index + 1,
      botId: ids[index],
      botName
    }))
  })
  view = await mount(panelModule, { host: mockHost({ requests: { 'board.get': snapshot } }) })

  const dots = ['🔴', '🔵', '🟢', '🟣', '🟡', '🩵', '🩷', '🟠', '🔷', '🟩', '🔴']
  const tones = ['danger', 'accent', 'success', 'neutral', 'warning', 'accent',
    'danger', 'warning', 'accent', 'success', 'danger']
  const assertBadges = () => {
    names.forEach((name, index) => {
      assert.equal(view?.find({ type: 'Badge', text: `${dots[index]} ${name}` })?.props.tone, tones[index])
    })
  }
  assertBadges()
  await view.post('board.updated', {
    ...snapshot,
    bots: [...snapshot.bots].reverse(),
    items: [...snapshot.items].reverse()
  })
  assertBadges()
  await view.select({ label: '봇 필터' }, ids[9])
  assert.equal(view.find({ type: 'Badge', text: '🟩 Bot 112' })?.props.tone, 'success')
  assert.equal(view.find({ type: 'Badge', text: '🔴 Bot 0' }), null)
})

test('renders semantic tones for all six item statuses and four lane counts', async () => {
  const sample = makeSampleSnapshot()
  const snapshot = makeSampleSnapshot({
    items: [...sample.items, { ...sample.items[4], uid: 'u-canceled', status: 'canceled' }],
    counts: { ...sample.counts, canceled: 1 }
  })
  view = await mount(panelModule, { host: mockHost({ requests: { 'board.get': snapshot } }) })

  const statuses = [
    ['결재/확인 필요', 'warning'],
    ['진행 중', 'accent'],
    ['대기', 'neutral'],
    ['예정', 'neutral'],
    ['완료', 'success'],
    ['취소됨', 'danger']
  ]
  for (const [text, tone] of statuses) {
    assert.equal(view.find({ type: 'Badge', text })?.props.tone, tone)
  }
  const laneCounts = view.findAll({ type: 'Badge', text: /^\d+건$/ })
  assert.deepEqual(laneCounts.map(({ props }) => props.tone), ['warning', 'accent', 'neutral', 'success'])
})

test('filters kanban items AND header/more counts by bot via Select and restores all bots', async () => {
  const snapshot = makeSampleSnapshot()
  const host = mockHost({
    requests: {
      'board.get': () => snapshot
    }
  })

  view = await mount(panelModule, { host })
  assert.equal(view.find({ text: '모의 데이터 (Mock)' }), null)
  assert.ok(view.find({ text: '결재 1' }))
  assert.ok(view.find({ text: '완료 25' }))

  // Select bot-build: header badges update to bot-build's counts (결재 0, 진행 1, 완료 2 -> +2 more) (n6, M1)
  await view.select({ label: '봇 필터' }, 'bot-build')
  assert.equal(view.valueOf({ label: '봇 필터' }), 'bot-build')
  assert.ok(view.find({ text: '결재 0' }))
  assert.ok(view.find({ text: '진행 1' }))
  assert.ok(view.find({ text: '완료 2' }))
  assert.ok(view.find({ text: '+2 more' }))
  assert.ok(view.find({ text: '[#64] 봇 칸반 패널 구현' }))
  assert.equal(view.find({ text: '[#70] 플러그인 로드 승인 요청' }), null)

  await view.select({ label: '봇 필터' }, 'all')
  assert.ok(view.find({ text: '결재 1' }))
  assert.ok(view.find({ text: '완료 25' }))
  assert.ok(view.find({ text: '[#70] 플러그인 로드 승인 요청' }))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('switches across all 5 kanban tabs and renders matching items, +N more, or empty state', async () => {
  const snapshot = makeSampleSnapshot()
  const host = mockHost({
    requests: {
      'board.get': () => snapshot
    }
  })

  view = await mount(panelModule, { host })

  await view.select({ label: '칸반 보기' }, 'needs-you')
  assert.ok(view.find({ text: '[#70] 플러그인 로드 승인 요청' }))
  assert.equal(view.find({ text: '[#64] 봇 칸반 패널 구현' }), null)

  await view.select({ label: '칸반 보기' }, 'in-progress')
  assert.ok(view.find({ text: '[#64] 봇 칸반 패널 구현' }))

  await view.select({ label: '칸반 보기' }, 'waiting')
  assert.ok(view.find({ text: '[#63] 리뷰 결과 수합 대기' }))
  assert.ok(view.find({ text: '[#62] 권한 지문 및 컴포넌트 규격 점검' }))

  await view.select({ label: '칸반 보기' }, 'done')
  assert.ok(view.find({ text: '[#59] 이전 릴리스 검증 완료' }))
  assert.ok(view.find({ text: '+24 more' }))

  // Select bot-build under needs-you tab (0 items and 0 moreCount) -> EmptyState
  await view.select({ label: '봇 필터' }, 'bot-build')
  await view.select({ label: '칸반 보기' }, 'needs-you')
  assert.ok(view.find({ label: '결재/확인 필요 일감이 없습니다' }))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('hides Spinner on initial load error, supports retry, and tracks overlapping refreshes with counter', async () => {
  let shouldFail = true
  let current = createEmptySnapshot(NOW)
  const pendingResolvers: Array<(snap: BoardSnapshot) => void> = []
  let holdRequests = false

  const host = mockHost({
    requests: {
      'board.get': () => {
        if (shouldFail) {
          throw hostError('unavailable', '초기 연결 실패')
        }
        if (holdRequests) {
          return new Promise<BoardSnapshot>((resolve) => {
            pendingResolvers.push(resolve)
          })
        }
        return current
      }
    }
  })

  view = await mount(panelModule, { host })
  // Spinner must be hidden when requestError is set and snapshot is null (n4)
  assert.equal(view.find({ label: '봇 일감 불러오는 중' }), null)
  assert.ok(view.find({ text: '초기 연결 실패' }))

  shouldFail = false
  current = makeSampleSnapshot()
  await view.press({ text: '다시 시도' })
  assert.ok(view.find({ text: '[#64] 봇 칸반 패널 구현' }))
  assert.equal(view.find({ text: '새로고침' })?.disabled, false)

  // Verify counter-based refreshing state across overlapping refreshes (n5)
  holdRequests = true
  const pressPromise = view.press({ text: '새로고침' })
  await Promise.resolve()
  assert.equal(pendingResolvers.length, 1)
  pendingResolvers[0]?.(current)
  await pressPromise
  holdRequests = false
  assert.equal(view.find({ text: '새로고침' })?.disabled, false)

  // Worker broadcasts board.updated with a newly added item
  const liveNext = makeSampleSnapshot({
    items: [
      {
        uid: 'u-88',
        number: 88,
        botId: 'bot-planning',
        botName: 'Planning Bot',
        title: '실시간 이벤트 반영 확인',
        status: 'in-progress',
        doneMeans: null,
        waitText: null,
        questionText: null,
        updatedAt: NOW,
        createdAt: NOW
      }
    ],
    counts: {
      needsYou: 0,
      inProgress: 1,
      waiting: 0,
      planned: 0,
      done: 0,
      canceled: 0
    },
    hasMore: false
  })
  await view.post('board.updated', liveNext)
  assert.ok(view.find({ text: '[#88] 실시간 이벤트 반영 확인' }))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('opens the wide board and clears a reported failure after retry', async () => {
  let attempts = 0
  const host = mockHost({
    requests: {
      'board.get': makeSampleSnapshot(),
      'board.openTab': () => {
        attempts += 1
        return attempts === 1
          ? { opened: false, error: '탭을 열 수 없습니다.' }
          : { opened: true, error: null }
      }
    }
  })
  view = await mount(panelModule, { host })

  assert.match(String(view.find({ text: '넓은 탭' })?.props.tooltip), /현재 워크스페이스.*봇 칸반 보드/)
  await view.press({ text: '넓은 탭' })
  assert.ok(view.find({ text: '탭을 열 수 없습니다.' }))
  await view.press({ text: '넓은 탭' })
  assert.equal(attempts, 2)
  assert.equal(view.find({ text: '탭을 열 수 없습니다.' }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})
