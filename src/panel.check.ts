import { defineCheck } from 'orca/testing'
import { createEmptySnapshot, type BoardSnapshot } from './protocol'

const BASE_TIME = 1795760000000

const POPULATED_SNAPSHOT: BoardSnapshot = {
  fetchedAt: BASE_TIME,
  bots: [
    {
      id: 'bot-planning',
      name: 'Planning Bot',
      openCount: 1,
      needsYouCount: 0,
      inProgressCount: 0,
      waitingCount: 1,
      plannedCount: 0,
      doneCount: 14,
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
      doneCount: 28,
      canceledCount: 0,
      truncated: false
    },
    {
      id: 'bot-release',
      name: 'Release Bot',
      openCount: 0,
      needsYouCount: 0,
      inProgressCount: 0,
      waitingCount: 0,
      plannedCount: 0,
      doneCount: 4,
      canceledCount: 0,
      truncated: false
    },
    {
      id: 'bot-search',
      name: 'Search Bot',
      openCount: 0,
      needsYouCount: 0,
      inProgressCount: 0,
      waitingCount: 0,
      plannedCount: 0,
      doneCount: 8,
      canceledCount: 0,
      truncated: false
    },
    {
      id: 'bot-operations',
      name: 'Operations Bot',
      openCount: 0,
      needsYouCount: 0,
      inProgressCount: 0,
      waitingCount: 0,
      plannedCount: 0,
      doneCount: 6,
      canceledCount: 0,
      truncated: false
    },
    {
      id: 'bot-design',
      name: 'Design Bot',
      openCount: 0,
      needsYouCount: 0,
      inProgressCount: 0,
      waitingCount: 0,
      plannedCount: 0,
      doneCount: 3,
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
    }
  ],
  items: [
    {
      uid: 'item-64',
      number: 64,
      botId: 'bot-build',
      botName: 'Build Bot',
      title: 'Orca 봇 칸반 패널 구현',
      status: 'in-progress',
      doneMeans: 'types/validate/test/check 전체 통과 및 리뷰 완료',
      waitText: null,
      questionText: null,
      updatedAt: BASE_TIME - 60_000,
      createdAt: BASE_TIME - 600_000
    },
    {
      uid: 'item-63',
      number: 63,
      botId: 'bot-planning',
      botName: 'Planning Bot',
      title: '봇 칸반 플러그인 통합 기획 및 배포 준비',
      status: 'waiting',
      doneMeans: '구현 및 교차 모델 코드 리뷰 완료 확인',
      waitText: '구현 브랜치 검증 및 코드 리뷰 완료 대기',
      questionText: null,
      updatedAt: BASE_TIME - 120_000,
      createdAt: BASE_TIME - 900_000
    },
    {
      uid: 'item-62',
      number: 62,
      botId: 'bot-review',
      botName: 'Review Bot',
      title: '봇 칸반 플러그인 코드 리뷰 예정',
      status: 'planned',
      doneMeans: '보안 권한 및 UI 컴포넌트 규칙 점검 완료',
      waitText: null,
      questionText: null,
      updatedAt: BASE_TIME - 240_000,
      createdAt: BASE_TIME - 950_000
    },
    {
      uid: 'item-59',
      number: 59,
      botId: 'bot-search',
      botName: 'Search Bot',
      title: '검색 인덱스 랭킹 및 요약 파이프라인 개선',
      status: 'done',
      doneMeans: '단위 테스트 및 벤치마크 검증 통과',
      waitText: null,
      questionText: null,
      updatedAt: BASE_TIME - 1_800_000,
      createdAt: BASE_TIME - 5_400_000
    }
  ],
  counts: {
    needsYou: 0,
    inProgress: 1,
    waiting: 1,
    planned: 1,
    done: 65,
    canceled: 0
  },
  truncated: false,
  hasMore: true,
  isMock: true,
  error: null
}

const NEEDS_YOU_ALERT_SNAPSHOT: BoardSnapshot = {
  fetchedAt: BASE_TIME,
  bots: [
    {
      id: 'bot-planning',
      name: 'Planning Bot',
      openCount: 2,
      needsYouCount: 1,
      inProgressCount: 1,
      waitingCount: 0,
      plannedCount: 0,
      doneCount: 14,
      canceledCount: 1,
      truncated: false
    },
    {
      id: 'bot-review',
      name: 'Review Bot',
      openCount: 1,
      needsYouCount: 1,
      inProgressCount: 0,
      waitingCount: 0,
      plannedCount: 0,
      doneCount: 11,
      canceledCount: 0,
      truncated: false
    }
  ],
  items: [
    {
      uid: 'item-70',
      number: 70,
      botId: 'bot-planning',
      botName: 'Planning Bot',
      title: '플러그인 개발 권한 승인 여부 확인',
      status: 'needs-you',
      doneMeans: '소유자 승인 후 로컬 개발 플러그인 로드',
      waitText: null,
      questionText: '검증이 완료된 bot-kanban 플러그인을 로컬 Orca에 로드할까요?',
      updatedAt: BASE_TIME - 30_000,
      createdAt: BASE_TIME - 300_000
    },
    {
      uid: 'item-71',
      number: 71,
      botId: 'bot-review',
      botName: 'Review Bot',
      title: '릴리스 태그 버전 확정 요청',
      status: 'needs-you',
      doneMeans: '버전 확정 및 변경 로그 반영',
      waitText: null,
      questionText: '첫 배포 버전을 v0.1.0으로 진행할까요?',
      updatedAt: BASE_TIME - 45_000,
      createdAt: BASE_TIME - 400_000
    },
    {
      uid: 'item-64',
      number: 64,
      botId: 'bot-planning',
      botName: 'Planning Bot',
      title: '봇 일감 상태 갱신 점검',
      status: 'in-progress',
      doneMeans: '경고 배지 및 상태바 톤 전환 확인',
      waitText: null,
      questionText: null,
      updatedAt: BASE_TIME - 90_000,
      createdAt: BASE_TIME - 500_000
    }
  ],
  counts: {
    needsYou: 2,
    inProgress: 1,
    waiting: 0,
    planned: 0,
    done: 25,
    canceled: 1
  },
  truncated: false,
  hasMore: true,
  isMock: true,
  error: null
}

export default defineCheck({
  empty: {
    storage: {
      mockMode: true,
      mockSnapshot: createEmptySnapshot(BASE_TIME)
    }
  },
  populated: {
    storage: {
      mockMode: true,
      mockSnapshot: POPULATED_SNAPSHOT
    }
  },
  needsYouAlert: {
    theme: 'light',
    storage: {
      mockMode: true,
      mockSnapshot: NEEDS_YOU_ALERT_SNAPSHOT
    }
  }
})
