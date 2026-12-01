import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, assert, hostError, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import * as main from './worker'
import {
  botItemListArgs,
  computeStatusBarState,
  createExecFileCliRunner,
  createWorkerController,
  extractCliEnvelopeError,
  extractQuestionText,
  extractWaitText,
  normalizeItemStatus,
  parseBotRoster,
  resolveBoardPluginKey,
  type CliRunner,
  type TimerHandle
} from './worker'
import { createEmptySnapshot } from './protocol'

const NOW = 1795760000000

let activeWorker: TestWorker | undefined
afterEach(async () => {
  if (activeWorker) {
    await activeWorker.deactivate()
    activeWorker = undefined
  }
})

test('loads the stored mock board and primes the status bar on activate without events', async () => {
  const seeded = {
    ...createEmptySnapshot(NOW),
    providers: [],
    counts: {
      needsYou: 0,
      inProgress: 2,
      waiting: 1,
      planned: 0,
      done: 5,
      canceled: 0
    }
  }

  const host = mockHost({ storage: { mockMode: true, mockSnapshot: seeded } })
  activeWorker = await mountWorker(main, { host, events: [] })

  const result = await activeWorker.request('board.get')
  assert.equal(result.isMock, true)
  assert.equal('providers' in result, false)

  const statusBarCalls = host.callsOf('statusBar.update') as Array<{
    id: string
    text: string
    tone: string
  }>
  assert.equal(statusBarCalls.length, 1)
  assert.equal(statusBarCalls[0]?.id, 'bot-kanban-status')
  assert.equal(statusBarCalls[0]?.tone, 'accent')
  assert.equal(
    statusBarCalls[0]?.text,
    '[Mock] Bots: 진행 2 · 결재 0 · 대기 1'
  )
  assert.deepEqual(activeWorker.refusals, [])
})

test('paginates open items without --all up to 5 pages using --bot=<id> and fetches recent closed items separately (M1, n1)', async () => {
  // Build 1 older needs_you item + 25 newer done items for bot-planning,
  // and 6 pages of open items (3 items/page in mock) for bot-paged to verify 5-page cap & truncated=true.
  const planningOpenItem = {
    uid: 'planning-open-1',
    number: 1,
    owner: { botId: 'bot-planning', name: 'Planning Bot' },
    title: '오래된 결재 대기 질문',
    doneMeans: '승인 완료',
    status: 'needs_you',
    wait: null,
    question: { questions: [{ ask: '배포 승인할까요?' }] },
    createdAt: NOW - 900_000,
    updatedAt: 1e20,
    lastActivityAt: NOW - 800_000
  }

  const planningDoneItems = Array.from({ length: 25 }, (_, idx) => ({
    uid: `planning-done-${idx + 2}`,
    number: idx + 2,
    owner: { botId: 'bot-planning', name: 'Planning Bot' },
    title: `완료 일감 ${idx + 2}`,
    doneMeans: null,
    status: 'done',
    wait: null,
    question: null,
    createdAt: NOW - (50_000 - idx * 1_000),
    updatedAt: NOW - (50_000 - idx * 1_000)
  })).sort((a, b) => b.updatedAt - a.updatedAt)

  const pagedOpenItems = Array.from({ length: 12 }, (_, idx) => ({
    uid: `paged-open-${idx + 100}`,
    number: idx + 100,
    owner: { botId: 'bot-paged', name: 'Review Bot' },
    title: `진행 일감 ${idx + 100}`,
    doneMeans: null,
    status: 'in_progress',
    wait: null,
    question: null,
    createdAt: NOW - idx * 1_000,
    updatedAt: NOW - idx * 1_000
  }))

  const cliCalls: string[][] = []

  const parseFlag = (args: readonly string[], name: string): string | null => {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]
      if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1)
      if (arg === name && i + 1 < args.length) return args[i + 1] ?? null
    }
    return null
  }

  const cliRunner: CliRunner = async (args) => {
    cliCalls.push([...args])
    const joined = args.join(' ')

    if (joined === 'bot list --json') {
      return {
        ok: true,
        result: {
          bots: [
            { id: 'bot-planning', name: 'Planning Bot' },
            { id: 'bot-paged', name: 'Review Bot' }
          ]
        }
      }
    }

    if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
      // Must never use --all, and must pass --bot=<id> (M1, n1)
      assert.equal(args.includes('--all'), false)
      assert.ok(args.some((a) => a.startsWith('--bot=')))

      const botSelector = parseFlag(args, '--bot')
      const statusFilter = parseFlag(args, '--status')
      const limitNum = Number(parseFlag(args, '--limit') ?? '50')
      const cursor = parseFlag(args, '--cursor')

      if (botSelector === 'bot-planning') {
        const pool =
          statusFilter === 'done,canceled' ? planningDoneItems : [planningOpenItem]
        const startIdx = cursor ? Number(cursor) : 0
        const slice = pool.slice(startIdx, startIdx + limitNum)
        const nextCursor =
          startIdx + limitNum < pool.length ? String(startIdx + limitNum) : null
        return {
          ok: true,
          result: {
            items: slice,
            counts: { needs_you: 1, done: 25, future_status: 42 },
            nextCursor
          }
        }
      }

      if (botSelector === 'bot-paged') {
        if (statusFilter === 'done,canceled') {
          return {
            ok: true,
            result: { items: [], counts: { in_progress: 12 }, nextCursor: null }
          }
        }
        // Simulate 2 items per page even when --limit 100 is requested so 6 pages exist (5-page cap triggers!)
        const effectivePageSize = Math.min(limitNum, 2)
        const startIdx = cursor ? Number(cursor) : 0
        const slice = pagedOpenItems.slice(startIdx, startIdx + effectivePageSize)
        const nextCursor =
          startIdx + effectivePageSize < pagedOpenItems.length
            ? String(startIdx + effectivePageSize)
            : null
        return {
          ok: true,
          result: {
            items: slice,
            counts: { in_progress: 12 },
            nextCursor
          }
        }
      }
    }

    throw new Error(`Unexpected CLI args: ${joined}`)
  }

  const controller = createWorkerController({ cliRunner, now: () => NOW })
  activeWorker = await mountWorker({
    default: controller.activate,
    deactivate: controller.deactivate
  })

  const snap = await activeWorker.request('board.get')
  assert.equal(snap.error, null)
  assert.equal(cliCalls[0]?.join(' '), 'bot list --json')
  assert.ok(cliCalls.slice(1).every((args) => args.slice(0, 3).join(' ') === 'bot item list'))

  // R1 reproduction check: older needs-you item MUST be present despite 25 newer done items!
  const needsYouItems = snap.items.filter((i) => i.status === 'needs-you')
  assert.equal(needsYouItems.length, 1)
  assert.equal(needsYouItems[0]?.uid, 'planning-open-1')
  assert.equal(needsYouItems[0]?.updatedAt, NOW - 800_000)
  assert.equal(needsYouItems[0]?.questionText, '배포 승인할까요?')

  // Closed items for bot-planning capped at 20 while counts.done is 25
  const planningClosedFetched = snap.items.filter(
    (i) => i.botId === 'bot-planning' && i.status === 'done'
  )
  assert.equal(planningClosedFetched.length, 20)
  assert.equal(snap.counts.done, 25)
  assert.equal(snap.counts.planned, 0)

  // bot-paged followed nextCursor for 5 pages (10 items out of 12) and marked truncated=true
  const pagedFetched = snap.items.filter((i) => i.botId === 'bot-paged')
  assert.equal(pagedFetched.length, 10)
  assert.equal(snap.truncated, true)
  assert.equal(snap.hasMore, true)
  assert.equal(snap.bots.find((b) => b.id === 'bot-paged')?.truncated, true)
  assert.equal(snap.bots.find((b) => b.id === 'bot-planning')?.truncated, false)
  assert.deepEqual(activeWorker.refusals, [])
})

test('reads the paired server of each bot from the bot list roster', () => {
  const roster = parseBotRoster({
    ok: true,
    result: {
      bots: [
        { id: 'local-bot', name: 'Local Bot' },
        { id: 'remote-bot', name: 'Remote Bot', server: { name: 'rossmann', on: 'rossmann' } },
        { id: 'shared-name', name: 'Twin', server: { name: 'twin', on: 'env-1234' } },
        { id: 'odd-server', name: 'Odd', server: { name: 'x', on: '' } },
        { name: 'Name Only' },
        { id: 'no-name' }
      ]
    }
  })
  assert.deepEqual(roster, [
    { id: 'local-bot', name: 'Local Bot', environment: null },
    { id: 'remote-bot', name: 'Remote Bot', environment: 'rossmann' },
    { id: 'shared-name', name: 'Twin', environment: 'env-1234' },
    { id: 'odd-server', name: 'Odd', environment: null },
    { id: 'Name Only', name: 'Name Only', environment: null }
  ])

  assert.deepEqual(botItemListArgs({ id: 'local-bot', name: 'Local Bot', environment: null }, ['--json']), [
    'bot',
    'item',
    'list',
    '--bot=local-bot',
    '--json'
  ])
  assert.deepEqual(
    botItemListArgs({ id: 'remote-bot', name: 'Remote Bot', environment: 'rossmann' }, ['--json']),
    ['bot', 'item', 'list', '--bot=remote-bot', '--environment=rossmann', '--json']
  )
})

test('fetches items of a bot on a paired server from that server, and local bots locally', async () => {
  const cliCalls: string[][] = []
  const item = (uid: string, botId: string, name: string) => ({
    uid,
    number: 1,
    owner: { botId, name },
    title: uid,
    doneMeans: null,
    status: 'in_progress',
    wait: null,
    question: null,
    createdAt: NOW - 1_000,
    updatedAt: NOW - 1_000
  })

  // Models the CLI on a client paired with a server: `bot list` returns the roster of every
  // computer, but `bot item list --bot` resolves the bot against the runtime it is routed to.
  const runtimeBots: Record<string, Record<string, string>> = {
    local: { 'local-bot': 'Local Bot' },
    rossmann: { 'remote-bot': 'Remote Bot' }
  }
  const cliRunner: CliRunner = async (args) => {
    cliCalls.push([...args])
    if (args.join(' ') === 'bot list --json') {
      return {
        ok: true,
        result: {
          bots: [
            { id: 'local-bot', name: 'Local Bot' },
            { id: 'remote-bot', name: 'Remote Bot', server: { name: 'rossmann', on: 'rossmann' } }
          ]
        }
      }
    }
    if (args.slice(0, 3).join(' ') === 'bot item list') {
      const botId = args.find((a) => a.startsWith('--bot='))?.slice('--bot='.length) ?? ''
      const environment =
        args.find((a) => a.startsWith('--environment='))?.slice('--environment='.length) ?? 'local'
      const name = runtimeBots[environment]?.[botId]
      if (!name) {
        throw new Error(`[invalid_argument] No bot named ${botId}`)
      }
      const closed = args.includes('done,canceled')
      return {
        ok: true,
        result: { items: closed ? [] : [item(`${botId}-1`, botId, name)], nextCursor: null }
      }
    }
    throw new Error(`Unexpected CLI args: ${args.join(' ')}`)
  }

  const controller = createWorkerController({ cliRunner, now: () => NOW })
  activeWorker = await mountWorker({
    default: controller.activate,
    deactivate: controller.deactivate
  })

  const snap = await activeWorker.request('board.get')
  assert.equal(snap.error, null)
  assert.deepEqual(
    snap.items.map((i) => i.uid).sort(),
    ['local-bot-1', 'remote-bot-1']
  )

  const itemCalls = cliCalls.filter((args) => args.slice(0, 3).join(' ') === 'bot item list')
  const remoteCalls = itemCalls.filter((args) => args.includes('--bot=remote-bot'))
  const localCalls = itemCalls.filter((args) => args.includes('--bot=local-bot'))
  assert.equal(remoteCalls.length, 2)
  assert.ok(remoteCalls.every((args) => args.includes('--environment=rossmann')))
  assert.equal(localCalls.length, 2)
  assert.ok(localCalls.every((args) => !args.some((a) => a.startsWith('--environment'))))
  assert.deepEqual(activeWorker.refusals, [])
})

test('coalesces three forced callers waiting on the same in-flight refresh (N1)', async () => {
  let releaseFetch!: () => void
  const firstFetch = new Promise<void>((resolve) => { releaseFetch = resolve })
  let markFirstFetchStarted!: () => void
  const firstFetchStarted = new Promise<void>((resolve) => { markFirstFetchStarted = resolve })
  let botListCalls = 0
  const controller = createWorkerController({
    cliRunner: async (args) => {
      if (args[0] === 'bot') {
        botListCalls++
        if (botListCalls === 1) {
          markFirstFetchStarted()
          await firstFetch
        }
        return { ok: true, result: { bots: [] } }
      }
      throw new Error('Unexpected CLI arguments')
    }
  })
  activeWorker = await mountWorker({
    default: controller.activate,
    deactivate: controller.deactivate
  }, { events: [] })
  await firstFetchStarted
  const forced = [
    activeWorker.command('bot-kanban.refresh'),
    activeWorker.command('bot-kanban.refresh'),
    activeWorker.request('board.get', { force: true })
  ]
  releaseFetch()
  await Promise.all(forced)
  assert.equal(botListCalls, 2)
  assert.equal(activeWorker.posts.length, 2)
})

test('returns, broadcasts and syncs live data when storage reads and writes fail (N2)', async () => {
  const host = mockHost({
    results: {
      'storage.get': () => { throw hostError('internal', 'read failed') },
      'storage.set': () => { throw hostError('internal', 'disk full') }
    }
  })
  const controller = createWorkerController({
    now: () => NOW,
    cliRunner: async (args) => {
      if (args[1] === 'list') return { ok: true, result: { bots: [{ id: 'bot-1', name: 'Test bot' }] } }
      if (args.includes('done,canceled')) return { ok: true, result: { items: [] } }
      return { ok: true, result: { items: [{ number: 1, title: 'Live item', status: 'planned' }] } }
    }
  })
  activeWorker = await mountWorker({
    default: controller.activate,
    deactivate: controller.deactivate
  }, { host, events: [] })

  const snapshot = await activeWorker.request('board.get')
  assert.equal(snapshot.error, null)
  assert.equal(snapshot.items[0]?.title, 'Live item')
  assert.deepEqual(activeWorker.posts, [{ event: 'board.updated', payload: snapshot }])
  assert.equal(host.callsOf('statusBar.update').length, 1)
  assert.ok(activeWorker.logs.some((log) => log.includes('storage.get (snapshot) failed: read failed')))
  assert.ok(activeWorker.logs.some((log) => log.includes('storage.set (snapshot) failed: disk full')))
})

test('uses the installed publisher only for a board inside the Orca profile plugin store', () => {
  const profile = mkdtempSync(join(tmpdir(), 'bot-kanban-profile-'))
  try {
    const hash = 'a'.repeat(64)
    const installed = join(profile, 'plugins', 'example.bot-kanban', hash, 'board.bot-kanban')
    const dev = join(profile, 'checkout', 'plugins', 'example.bot-kanban', hash, 'board.bot-kanban')
    for (const path of [installed, dev]) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, '')
    }
    assert.equal(resolveBoardPluginKey(installed, profile), 'example.bot-kanban')
    assert.equal(resolveBoardPluginKey(dev, profile), 'local.bot-kanban')
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('registers the bundled board editor and open command without a new-file contribution', () => {
  const manifestPath = fileURLToPath(new URL('../orca-plugin.json', import.meta.url))
  const { contributes } = JSON.parse(readFileSync(manifestPath, 'utf8'))
  assert.equal(contributes.newFiles, undefined)
  assert.ok(contributes.customEditors.some((editor: { filenames: string[] }) =>
    editor.filenames.includes('board.bot-kanban')
  ))
  assert.ok(contributes.commands.some((command: { id: string }) =>
    command.id === 'bot-kanban.openBoard'
  ))
  assert.equal(contributes.statusBarItems[0]?.command, 'bot-kanban.openBoard')
})

test('opens the tracked board through the request and command and reports sanitized CLI failures', async () => {
  const calls: Array<readonly string[]> = []
  let openError: Error | null = null
  let botListCalls = 0
  const controller = createWorkerController({
    cliRunner: async (args) => {
      if (args[0] === 'plugin') {
        calls.push(args)
        if (openError) throw openError
        return { ok: true }
      }
      if (args[0] === 'bot') botListCalls++
      return { ok: true, result: {} }
    }
  })
  activeWorker = await mountWorker({
    default: controller.activate,
    deactivate: controller.deactivate
  }, { events: [] })
  await activeWorker.request('board.get')
  assert.deepEqual(await activeWorker.request('board.openTab'), { opened: true, error: null })
  assert.equal(botListCalls, 1)
  assert.equal(await activeWorker.command('bot-kanban.openBoard'), '넓은 탭으로 봇 칸반을 열었습니다.')
  await activeWorker.request('board.get')
  assert.equal(botListCalls, 2)

  const boardPath = fileURLToPath(new URL('../board.bot-kanban', import.meta.url))
  const expected = ['plugin', 'open', 'local.bot-kanban', '--editor', boardPath, '--json']
  assert.deepEqual(calls, [expected, expected])

  openError = new Error('  tab unavailable\n try again  ')
  assert.deepEqual(await activeWorker.request('board.openTab'), {
    opened: false,
    error: 'tab unavailable try again'
  })
  await assert.rejects(() => activeWorker!.command('bot-kanban.openBoard'), /tab unavailable try again/)
})

test('executes trailing refresh after events inside 5s window or during in-flight fetch, and clears timer on deactivate (M2, m4)', async () => {
  let clock = NOW
  let needsYouActive = false
  let releaseInFlight: (() => void) | undefined
  let holdNextBotList = false
  let nextTimerId = 1
  const scheduled = new Map<number, { cb: () => void; runAt: number }>()

  const setTimer = (cb: () => void, delayMs: number): TimerHandle => {
    const id = nextTimerId++
    scheduled.set(id, { cb, runAt: clock + delayMs })
    return id as unknown as TimerHandle
  }
  const clearTimer = (handle: TimerHandle): void => {
    scheduled.delete(handle as unknown as number)
  }
  const advanceClockAndFlushTimers = async (ms: number): Promise<void> => {
    clock += ms
    for (const [id, entry] of [...scheduled.entries()]) {
      if (entry.runAt <= clock) {
        scheduled.delete(id)
        entry.cb()
      }
    }
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  }

  let botListCalls = 0
  const cliRunner: CliRunner = async (args) => {
    if (args[0] === 'bot' && args[1] === 'list') {
      botListCalls += 1
      if (holdNextBotList) {
        holdNextBotList = false
        await new Promise<void>((resolve) => {
          releaseInFlight = resolve
        })
      }
      return { ok: true, result: { bots: [{ id: 'bot-1', name: 'Planning Bot' }] } }
    }
    if (args.includes('done,canceled')) {
      return { ok: true, result: { items: [], counts: needsYouActive ? { needs_you: 1 } : {} } }
    }
    return {
      ok: true,
      result: {
        items: needsYouActive
          ? [
              {
                uid: 'ny-1',
                number: 99,
                owner: { botId: 'bot-1', name: 'Planning Bot' },
                title: '긴급 확인 질문',
                status: 'needs_you',
                question: '진행할까요?',
                createdAt: clock,
                updatedAt: clock
              }
            ]
          : [],
        counts: needsYouActive ? { needs_you: 1 } : {}
      }
    }
  }

  const controller = createWorkerController({
    cliRunner,
    now: () => clock,
    debounceMs: 5_000,
    setTimer,
    clearTimer
  })

  activeWorker = await mountWorker({
    default: controller.activate,
    deactivate: controller.deactivate
  })

  await activeWorker.request('board.get')
  const callsAfterInit = botListCalls
  assert.equal(callsAfterInit, 1)

  // State changes 1s after startup (inside the 5s window!) and two burst events arrive
  clock += 1_000
  needsYouActive = true
  await activeWorker.emit('agent.status.changed', {
    workspaceId: null,
    paneKey: 'pane-1',
    state: 'waiting',
    receivedAt: clock
  })
  clock += 500
  await activeWorker.emit('agent.status.changed', {
    workspaceId: null,
    paneKey: 'pane-1',
    state: 'waiting',
    receivedAt: clock
  })

  // Still inside 5s window -> not refreshed yet, exactly 1 trailing timer scheduled for t = NOW + 5000
  assert.equal(botListCalls, 1)
  assert.equal(scheduled.size, 1)

  // Advance past end of 5s window with NO further events -> trailing refresh MUST fire and post needsYou=1!
  await advanceClockAndFlushTimers(4_000)
  const latestSnap = await activeWorker.request('board.get')
  assert.equal(botListCalls, 2)
  assert.equal(latestSnap.counts.needsYou, 1)
  assert.equal(latestSnap.items[0]?.uid, 'ny-1')
  assert.equal(computeStatusBarState(latestSnap).tone, 'warning')

  // Test event arriving DURING an in-flight refresh (elapsed >= 5s when in-flight settles)
  clock += 6_000
  holdNextBotList = true
  const slowEvent = activeWorker.emit('agent.status.changed', {
    workspaceId: null,
    paneKey: 'pane-1',
    state: 'working',
    receivedAt: clock
  })
  await Promise.resolve()
  // While slowEvent's refresh is in flight, state changes back to 0 and another event arrives
  needsYouActive = false
  clock += 6_000
  const nextEvent = activeWorker.emit('agent.status.changed', {
    workspaceId: null,
    paneKey: 'pane-1',
    state: 'working',
    receivedAt: clock
  })
  const resumeFetch: (() => void) | undefined = releaseInFlight
  resumeFetch?.()
  await Promise.all([slowEvent, nextEvent])
  await Promise.resolve()
  await Promise.resolve()
  const afterInFlightSnap = await activeWorker.request('board.get')
  assert.equal(botListCalls, 4)
  assert.equal(afterInFlightSnap.counts.needsYou, 0)

  // Schedule another trailing timer inside window and verify deactivate() clears it cleanly
  clock += 1_000
  await activeWorker.emit('agent.status.changed', {
    workspaceId: null,
    paneKey: 'pane-1',
    state: 'done',
    receivedAt: clock
  })
  assert.equal(scheduled.size, 1)
  await activeWorker.deactivate()
  activeWorker = undefined
  assert.equal(scheduled.size, 0)
})

test('preserves the previous board and per-bot items on CLI failures (m1)', async () => {
  let mode: 'ok' | 'botListFail' | 'singleBotFail' = 'ok'
  let clock = NOW

  const cliRunner: CliRunner = async (args) => {
    if (args[0] === 'bot' && args[1] === 'list') {
      if (mode === 'botListFail') throw new Error('bot list timeout')
      return {
        ok: true,
        result: {
          bots: [
            { id: 'bot-planning', name: 'Planning Bot' },
            { id: 'bot-build', name: 'Build Bot' }
          ]
        }
      }
    }
    const isPlanning = args.includes('--bot=bot-planning')
    if (isPlanning && mode === 'singleBotFail') {
      throw new Error('planning item timeout')
    }
    if (args.includes('done,canceled')) {
      return { ok: true, result: { items: [], counts: { in_progress: 1 } } }
    }
    return {
      ok: true,
      result: {
        items: [
          {
            uid: isPlanning ? 'planning-1' : 'build-1',
            number: isPlanning ? 10 : 20,
            owner: {
              botId: isPlanning ? 'bot-planning' : 'bot-build',
              name: isPlanning ? 'Planning Bot' : 'Build Bot'
            },
            title: isPlanning ? 'Planning item' : 'Build item',
            status: 'in_progress',
            createdAt: clock,
            updatedAt: clock
          }
        ],
        counts: { in_progress: 1 }
      }
    }
  }

  const controller = createWorkerController({ cliRunner, now: () => clock })
  activeWorker = await mountWorker({
    default: controller.activate,
    deactivate: controller.deactivate
  })

  const first = await activeWorker.request('board.get')
  assert.equal(first.items.length, 2)
  assert.equal(first.counts.inProgress, 2)
  assert.equal(first.error, null)

  // A bot-list failure preserves the previous board.
  clock += 10_000
  mode = 'botListFail'
  const second = await activeWorker.request('board.get', { force: true })
  assert.equal(second.items.length, 2)
  assert.equal(second.counts.inProgress, 2)
  assert.match(String(second.error), /봇 목록 갱신 실패 \(이전 보드 유지\)/)

  // A single item-list failure preserves the affected bot while refreshing the other one.
  clock += 10_000
  mode = 'singleBotFail'
  const third = await activeWorker.request('board.get', { force: true })
  assert.equal(third.items.length, 2)
  assert.equal(third.counts.inProgress, 2)
  assert.match(String(third.error), /Planning Bot 일감 갱신 실패 \(이전 데이터 유지\)/)
})

test('parses CLI JSON error envelopes, truncates stderr, never embeds raw stdout, and detects timeouts (m2)', async () => {
  const nodeRunner = createExecFileCliRunner(process.execPath, 80)

  // 1. Exit 1 with JSON error envelope on stdout: extracts code + message, never leaks extra stdout fields
  await assert.rejects(
    () =>
      nodeRunner([
        '-e',
        'process.stdout.write(JSON.stringify({ id: "local", ok: false, error: { code: "invalid_argument", message: "No bot named xyz" }, sensitive: "SECRET_TOKEN_123" })); process.exit(1)'
      ]),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : ''
      assert.equal(msg, '[invalid_argument] No bot named xyz')
      assert.equal(msg.includes('SECRET_TOKEN_123'), false)
      return true
    }
  )

  // 2. Exit 1 with non-JSON stdout and long stderr: truncates stderr and never embeds raw stdout
  await assert.rejects(
    () =>
      nodeRunner([
        '-e',
        'process.stdout.write(["RAW", "STDOUT", "DO_NOT_EXPOSE"].join("_")); process.stderr.write("E".repeat(500)); process.exit(1)'
      ]),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : ''
      assert.equal(msg.includes('RAW_STDOUT_DO_NOT_EXPOSE'), false)
      assert.ok(msg.length <= 340)
      assert.ok(msg.endsWith('…'))
      return true
    }
  )

  // 3. Timeout: killed after 80ms -> clear timeout error message
  await assert.rejects(
    () => nodeRunner(['-e', 'setTimeout(() => {}, 2000)']),
    /timed out after 80ms/
  )

  assert.equal(
    extractCliEnvelopeError('{"ok":false,"error":{"code":"not_found","message":"Missing"}}'),
    '[not_found] Missing'
  )
  assert.equal(normalizeItemStatus('needs_you'), 'needs-you')
  assert.equal(normalizeItemStatus('in_progress'), 'in-progress')
  assert.equal(normalizeItemStatus('cancelled'), 'canceled')
  assert.equal(extractWaitText({ text: 'CI 대기' }), 'CI 대기')
  assert.equal(extractQuestionText(['질문 1?', { text: '질문 2?' }]), '질문 1? / 질문 2?')
  assert.equal(computeStatusBarState(createEmptySnapshot(NOW)).tone, 'neutral')
})
