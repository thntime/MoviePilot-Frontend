import type { DownloadingInfo } from '@/api/types'
import DownloadingListView from '@/views/reorganize/DownloadingListView.vue'
import { fireEvent, screen, waitFor, within } from '@testing-library/vue'
import { renderWithProviders } from '@tests/support/render'
import { downloadActionHandler, downloadingListHandler } from '@tests/support/msw/handlers/download'
import { apiFailureJson, apiJson } from '@tests/support/msw/response'
import { server } from '@tests/support/msw/server'
import { http } from 'msw'
import { defineComponent, ref, type PropType, type Ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}))

vi.mock('vue-toastification', () => ({
  useToast: () => toastMocks,
}))

const refreshMocks = vi.hoisted(() => ({
  registrations: [] as Array<{
    callback: () => Promise<void> | void
    condition: Ref<boolean>
    id: string
    immediate: boolean
    interval: number
    kind: 'conditional' | 'unconditional'
  }>,
}))

vi.mock('@/composables/useBackground', async () => {
  const { computed, onMounted, ref, watch } = await import('vue')

  function register(
    kind: 'conditional' | 'unconditional',
    id: string,
    callback: () => Promise<void> | void,
    condition: Ref<boolean>,
    interval: number,
    immediate: boolean,
  ) {
    refreshMocks.registrations.push({ callback, condition, id, immediate, interval, kind })
    if (kind === 'conditional') {
      onMounted(() => {
        if (condition.value && immediate) void callback()
      })
      watch(condition, active => {
        if (active && immediate) void callback()
      })
    }
    return {
      isActive: ref(condition.value),
      loading: ref(false),
      refresh: callback,
      start: vi.fn(),
      stop: vi.fn(),
    }
  }

  return {
    useBackground: () => ({
      useConditionalDataRefresh: (
        id: string,
        callback: () => Promise<void> | void,
        condition: Ref<boolean>,
        interval: number,
        immediate = true,
      ) => register('conditional', id, callback, condition, interval, immediate),
      useDataRefresh: (id: string, callback: () => Promise<void> | void, interval: number) =>
        register(
          'unconditional',
          id,
          callback,
          computed(() => true),
          interval,
          true,
        ),
    }),
  }
})

const LoadingBannerStub = defineComponent({
  template: '<div data-testid="loading-banner">loading</div>',
})

const NoDataFoundStub = defineComponent({
  template: '<div data-testid="no-data">empty</div>',
})

const DownloadingCardStub = defineComponent({
  props: {
    downloaderName: String,
    downloaderType: String,
    info: Object,
  },
  emits: ['updated'],
  template: `
    <article :data-testid="\`download-\${info.hash}\`">
      {{ info.title }}|{{ downloaderName }}|{{ downloaderType }}
      <button type="button" @click="$emit('updated')">refresh {{ info.hash }}</button>
    </article>
  `,
})

const ProgressiveCardGridStub = defineComponent({
  props: {
    getItemKey: {
      type: Function as PropType<(item: DownloadingInfo) => string | undefined>,
      required: true,
    },
    items: {
      type: Array as PropType<DownloadingInfo[]>,
      default: () => [],
    },
  },
  template: `
    <div data-testid="grid">
      <div v-for="item in items" :key="getItemKey(item)" :data-item-key="getItemKey(item)">
        <slot :item="item" />
      </div>
    </div>
  `,
})

function downloading(hash: string, title: string, overrides: Partial<DownloadingInfo> = {}): DownloadingInfo {
  return {
    dlspeed: '2 MiB',
    hash,
    left_time: '1 小时',
    media: { title },
    name: title,
    progress: 20,
    size: 1024,
    state: 'downloading',
    title,
    upspeed: '1 MiB',
    userid: 'tester',
    username: 'tester',
    ...overrides,
  }
}

async function renderList(
  props: { active?: boolean; name?: string; type?: string } = {},
  options: {
    onRequest?: (url: URL) => void
    response?: DownloadingInfo[] | ((url: URL) => DownloadingInfo[] | Promise<DownloadingInfo[]>)
    status?: number
    superUser?: boolean
    userName?: string
  } = {},
) {
  server.use(downloadingListHandler(options.response ?? [], options.status ?? 200, options.onRequest))
  return renderWithProviders(DownloadingListView, {
    props: {
      active: props.active ?? true,
      name: props.name ?? 'primary',
      type: props.type ?? 'qbittorrent',
    },
    initialState: {
      user: {
        superUser: options.superUser ?? false,
        userName: options.userName ?? 'tester',
      },
    },
    global: {
      stubs: {
        DownloadingCard: DownloadingCardStub,
        LoadingBanner: LoadingBannerStub,
        NoDataFound: NoDataFoundStub,
        ProgressiveCardGrid: ProgressiveCardGridStub,
      },
    },
  })
}

async function runRegisteredRefreshes() {
  const jobsById = new Map(refreshMocks.registrations.map(registration => [registration.id, registration]))
  await Promise.all(
    [...jobsById.values()]
      .filter(registration => registration.condition.value)
      .map(registration => registration.callback()),
  )
}

beforeEach(() => {
  refreshMocks.registrations.length = 0
  toastMocks.success.mockReset()
  toastMocks.error.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('DownloadingListView loading and ownership', () => {
  it('queries the selected downloader and filters a normal user by either owner field', async () => {
    const requested = vi.fn()
    await renderList(
      { name: 'qb-main', type: 'qbittorrent' },
      {
        onRequest: requested,
        response: [
          downloading('own-id', 'Own by id', { userid: 'tester', username: 'other' }),
          downloading('', 'Own by name', { userid: 'other', username: 'tester' }),
          downloading('other', 'Other task', { userid: 'other', username: 'other' }),
        ],
      },
    )

    expect(await screen.findByText(/Own by id\|qb-main\|qbittorrent/)).toBeInTheDocument()
    expect(screen.getByText(/Own by name\|qb-main\|qbittorrent/)).toBeInTheDocument()
    expect(screen.getByText(/Own by id\|qb-main\|qbittorrent/).parentElement).toHaveAttribute('data-item-key', 'own-id')
    expect(screen.getByText(/Own by name\|qb-main\|qbittorrent/).parentElement).toHaveAttribute(
      'data-item-key',
      'Own by name',
    )
    expect(screen.queryByText(/Other task\|qb-main\|qbittorrent/)).not.toBeInTheDocument()
    expect(requested).toHaveBeenCalledOnce()
    expect(requested.mock.calls[0][0].searchParams.get('name')).toBe('qb-main')
  })

  it('lets a superuser see every task', async () => {
    await renderList(
      { name: 'transmission' },
      {
        response: [
          downloading('own', 'Own task'),
          downloading('other', 'Other task', { userid: 'other', username: 'other' }),
        ],
        superUser: true,
      },
    )

    expect(await screen.findByText(/Own task\|transmission\|qbittorrent/)).toBeInTheDocument()
    expect(screen.getByText(/Other task\|transmission\|qbittorrent/)).toBeInTheDocument()
  })

  it('replaces the loading state with the successful empty state', async () => {
    let resolveResponse: ((value: DownloadingInfo[]) => void) | undefined
    await renderList(
      {},
      {
        response: () =>
          new Promise<DownloadingInfo[]>(resolve => {
            resolveResponse = resolve
          }),
      },
    )
    expect(screen.getByTestId('loading-banner')).toBeInTheDocument()

    await waitFor(() => expect(resolveResponse).toBeTypeOf('function'))
    resolveResponse?.([])
    expect(await screen.findByTestId('no-data')).toBeInTheDocument()
    expect(screen.queryByTestId('loading-banner')).not.toBeInTheDocument()
  })

  it('does not misrepresent an HTTP failure as a successful empty snapshot', async () => {
    await renderList({}, { status: 503 })

    await waitFor(() => expect(console.error).toHaveBeenCalled())
    expect(screen.queryByTestId('no-data')).not.toBeInTheDocument()
  })
})

describe('DownloadingListView refresh ownership', () => {
  it('refreshes the current downloader after a task settings update', async () => {
    const requested = vi.fn()
    let snapshot = [downloading('task', 'Before update')]
    await renderList(
      { name: 'qb-main' },
      {
        onRequest: requested,
        response: () => snapshot,
        superUser: true,
      },
    )

    expect(await screen.findByText(/Before update\|qb-main\|qbittorrent/)).toBeInTheDocument()
    snapshot = [downloading('task', 'After update')]
    await fireEvent.click(screen.getByRole('button', { name: 'refresh task' }))

    expect(await screen.findByText(/After update\|qb-main\|qbittorrent/)).toBeInTheDocument()
    expect(requested).toHaveBeenCalledTimes(2)
  })

  it('uses downloader-scoped identities and refreshes only the active downloader snapshot', async () => {
    const requested = vi.fn()
    const snapshots: Record<string, DownloadingInfo[]> = {
      alpha: [downloading('alpha-old', 'Alpha old')],
      beta: [downloading('beta-old', 'Beta old')],
    }
    server.use(downloadingListHandler(url => snapshots[url.searchParams.get('name') || ''] ?? [], 200, requested))

    const Host = defineComponent({
      components: { DownloadingListView },
      setup() {
        const activeName = ref('alpha')
        return { activeName }
      },
      template: `
        <button type="button" @click="activeName = 'beta'">activate beta</button>
        <DownloadingListView name="alpha" :active="activeName === 'alpha'" />
        <DownloadingListView name="beta" :active="activeName === 'beta'" />
      `,
    })
    await renderWithProviders(Host, {
      initialState: { user: { superUser: true, userName: 'admin' } },
      global: {
        stubs: {
          DownloadingCard: DownloadingCardStub,
          LoadingBanner: LoadingBannerStub,
          NoDataFound: NoDataFoundStub,
          ProgressiveCardGrid: ProgressiveCardGridStub,
        },
      },
    })

    expect(await screen.findByText(/Alpha old\|alpha\|/)).toBeInTheDocument()
    expect(await screen.findByText(/Beta old\|beta\|/)).toBeInTheDocument()
    expect(requested).toHaveBeenCalledTimes(2)
    expect(requested.mock.calls.map(call => call[0].searchParams.get('name')).sort()).toEqual(['alpha', 'beta'])
    snapshots.alpha = [downloading('alpha-new', 'Alpha new')]
    snapshots.beta = [downloading('beta-new', 'Beta new')]

    await runRegisteredRefreshes()

    await waitFor(() => expect(screen.getByText(/Alpha new\|alpha\|/)).toBeInTheDocument())
    expect(screen.queryByText(/Alpha old\|alpha\|/)).not.toBeInTheDocument()
    expect(screen.getByText(/Beta old\|beta\|/)).toBeInTheDocument()
    expect(screen.queryByText(/Beta new\|beta\|/)).not.toBeInTheDocument()
    expect(requested).toHaveBeenCalledTimes(3)
    expect(requested.mock.calls.filter(call => call[0].searchParams.get('name') === 'alpha')).toHaveLength(2)
    expect(requested.mock.calls.filter(call => call[0].searchParams.get('name') === 'beta')).toHaveLength(1)

    snapshots.alpha = [downloading('alpha-later', 'Alpha later')]
    snapshots.beta = [downloading('beta-activated', 'Beta activated')]
    await fireEvent.click(screen.getByRole('button', { name: 'activate beta' }))

    await waitFor(() => expect(screen.getByText(/Beta activated\|beta\|/)).toBeInTheDocument())
    expect(requested).toHaveBeenCalledTimes(4)
    expect(requested.mock.calls.filter(call => call[0].searchParams.get('name') === 'alpha')).toHaveLength(2)
    expect(requested.mock.calls.filter(call => call[0].searchParams.get('name') === 'beta')).toHaveLength(2)

    snapshots.beta = [downloading('beta-new', 'Beta new')]
    await runRegisteredRefreshes()

    await waitFor(() => expect(screen.getByText(/Beta new\|beta\|/)).toBeInTheDocument())
    expect(screen.getByText(/Alpha new\|alpha\|/)).toBeInTheDocument()
    expect(screen.queryByText(/Alpha later\|alpha\|/)).not.toBeInTheDocument()
    expect(requested).toHaveBeenCalledTimes(5)
    expect(requested.mock.calls.filter(call => call[0].searchParams.get('name') === 'alpha')).toHaveLength(2)
    expect(requested.mock.calls.filter(call => call[0].searchParams.get('name') === 'beta')).toHaveLength(3)
    expect(refreshMocks.registrations).toEqual([
      expect.objectContaining({
        id: 'downloading-list-alpha',
        immediate: false,
        interval: 3000,
        kind: 'conditional',
      }),
      expect.objectContaining({
        id: 'downloading-list-beta',
        immediate: false,
        interval: 3000,
        kind: 'conditional',
      }),
    ])
  })
})

describe('DownloadingListView bulk actions', () => {
  function recordActions(actions: string[], operation: 'start' | 'stop', hash: string, success = true) {
    return downloadActionHandler(operation, hash, { success }, 200, url => {
      actions.push(`${operation}:${hash}:${url.searchParams.get('name')}`)
    })
  }

  it('pauses only downloading tasks and never starts paused tasks', async () => {
    const actions: string[] = []
    await renderList(
      { name: 'qb-main' },
      {
        superUser: true,
        response: [
          downloading('down-a', 'Down A'),
          downloading('paused-a', 'Paused A', { state: 'paused' }),
          downloading('down-b', 'Down B'),
          downloading('done-a', 'Done A', { state: 'completed' }),
        ],
      },
    )
    server.use(
      recordActions(actions, 'stop', 'down-a'),
      recordActions(actions, 'stop', 'down-b'),
      recordActions(actions, 'start', 'paused-a'),
      recordActions(actions, 'start', 'down-a'),
    )

    const button = await screen.findByTestId('pause-all')
    expect(button).toBeEnabled()
    await fireEvent.click(button)

    await waitFor(() => expect(actions).toHaveLength(2))
    expect(actions.sort()).toEqual(['stop:down-a:qb-main', 'stop:down-b:qb-main'])
    expect(toastMocks.success).toHaveBeenCalledWith('成功 2 个')
  })

  it('resumes only paused tasks and skips downloading, error and completed tasks', async () => {
    const actions: string[] = []
    await renderList(
      { name: 'netdisk-main' },
      {
        superUser: true,
        response: [
          downloading('down-a', 'Down A'),
          downloading('paused-a', 'Paused A', { state: 'paused' }),
          downloading('paused-b', 'Paused B', { state: 'paused' }),
          downloading('error-a', 'Error A', { state: 'error' }),
          downloading('done-a', 'Done A', { state: 'completed' }),
        ],
      },
    )
    server.use(
      recordActions(actions, 'start', 'paused-a'),
      recordActions(actions, 'start', 'paused-b'),
      recordActions(actions, 'stop', 'down-a'),
      recordActions(actions, 'start', 'error-a'),
    )

    await fireEvent.click(await screen.findByTestId('resume-all'))

    await waitFor(() => expect(actions).toHaveLength(2))
    expect(actions.sort()).toEqual(['start:paused-a:netdisk-main', 'start:paused-b:netdisk-main'])
    expect(toastMocks.success).toHaveBeenCalledWith('成功 2 个')
  })

  it('disables both buttons when no matching task is visible', async () => {
    await renderList(
      { name: 'qb-main' },
      {
        superUser: true,
        response: [
          downloading('done-a', 'Done A', { state: 'completed' }),
          downloading('error-a', 'Error A', { state: 'error' }),
        ],
      },
    )

    expect(await screen.findByTestId('pause-all')).toBeDisabled()
    expect(screen.getByTestId('resume-all')).toBeDisabled()
  })

  it('reports partial failure and keeps the failed task visible', async () => {
    await renderList(
      { name: 'qb-main' },
      {
        superUser: true,
        response: [downloading('ok', 'Will pause'), downloading('bad', 'Cannot pause')],
      },
    )
    server.use(
      downloadActionHandler('stop', 'ok'),
      downloadActionHandler('stop', 'bad', { success: false, message: '下载器拒绝' }),
    )

    await fireEvent.click(await screen.findByTestId('pause-all'))

    await waitFor(() => expect(toastMocks.error).toHaveBeenCalledWith('成功 1 个，失败 1 个'))
    expect(toastMocks.success).not.toHaveBeenCalled()
    expect(screen.getByText(/Cannot pause\|qb-main\|qbittorrent/)).toBeInTheDocument()
  })

  it('sends only one round when clicked repeatedly while the request is in flight', async () => {
    const calls = vi.fn()
    await renderList(
      { name: 'qb-main' },
      {
        superUser: true,
        response: [downloading('down-a', 'Down A'), downloading('down-b', 'Down B')],
      },
    )
    server.use(
      downloadActionHandler('stop', 'down-a', { success: true }, 200, async () => {
        calls()
        await new Promise(resolve => setTimeout(resolve, 50))
      }),
      downloadActionHandler('stop', 'down-b'),
    )

    const button = await screen.findByTestId('pause-all')
    await fireEvent.click(button)
    await fireEvent.click(button)

    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('成功 2 个'))
    expect(calls).toHaveBeenCalledOnce()
  })

  it('only acts on tasks visible to the current user', async () => {
    const actions: string[] = []
    await renderList(
      { name: 'qb-main' },
      {
        response: [
          downloading('own', 'Own', { userid: 'tester', username: 'tester' }),
          downloading('other', 'Other', { userid: 'other', username: 'other' }),
        ],
      },
    )
    server.use(recordActions(actions, 'stop', 'own'), recordActions(actions, 'stop', 'other'))

    await fireEvent.click(await screen.findByTestId('pause-all'))

    await waitFor(() => expect(actions).toHaveLength(1))
    expect(actions[0]).toBe('stop:own:qb-main')
  })
})

describe('DownloadingListView control deck', () => {
  it('assembles the task overview and bulk actions into one control surface', async () => {
    await renderList(
      { name: 'qb-main', type: 'qbittorrent' },
      {
        superUser: true,
        response: [
          downloading('active', 'Active'),
          downloading('paused', 'Paused', { state: 'paused' }),
          downloading('done', 'Done', { state: 'completed' }),
        ],
      },
    )

    const deck = await screen.findByTestId('downloading-control-deck')
    expect(within(deck).getByTestId('downloading-summary')).toHaveTextContent(/1\s*下载中/)
    expect(within(deck).getByTestId('downloading-summary')).toHaveTextContent(/1\s*已暂停/)
    expect(within(deck).getByTestId('pause-all')).toBeInTheDocument()
    expect(within(deck).getByTestId('resume-all')).toBeInTheDocument()
    expect(deck).not.toHaveClass('download-deck--with-rate')
  })
})

describe('DownloadingListView netdisk rate limit', () => {
  const rateLimitUrl = new URL('download/netdisk/rate-limit', 'http://localhost/api/v1/').href

  function rateLimitData(
    overrides: Partial<{
      rate_limit_kb: number
      effective_limit_kb: number
      scheduled: boolean
      schedule_enabled: boolean
    }> = {},
  ) {
    return {
      rate_limit_kb: 10240,
      effective_limit_kb: 5120,
      scheduled: true,
      schedule_enabled: true,
      ...overrides,
    }
  }

  it('shows the server base value and active schedule hint only for a superuser on the netdisk tab', async () => {
    const requested = vi.fn()
    server.use(
      http.get(rateLimitUrl, () => {
        requested()
        return apiJson(rateLimitData())
      }),
    )
    await renderList({ name: 'netdisk-main', type: 'netdisk' }, { superUser: true, response: [] })

    const input = await screen.findByLabelText('全局下载限速')
    expect(input).toHaveValue(10)
    expect(input).toHaveAttribute('placeholder', '例如 10')
    expect(screen.getByText('0 = 不限速')).toBeInTheDocument()
    expect(screen.getByText('MB/s')).toBeInTheDocument()
    expect(screen.getByTestId('netdisk-rate-limit-scheduled')).toHaveTextContent('5 MB/s')
    const scheduleSwitch = screen.getByRole('switch', { name: '采用按时段限速' })
    expect(scheduleSwitch).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('关闭后忽略时段表，按全局下载限速的常驻值限速；时段表保留')).toBeInTheDocument()
    expect(screen.getByTestId('downloading-control-deck')).toHaveClass('download-deck--with-rate')
    expect(screen.getByTestId('downloading-control-deck')).toContainElement(screen.getByTestId('netdisk-rate-limit'))
    expect(requested).toHaveBeenCalledOnce()
  })

  it('does not load or render the rate limit control for qbittorrent or a normal user', async () => {
    const requested = vi.fn()
    server.use(
      http.get(rateLimitUrl, () => {
        requested()
        return apiJson(rateLimitData())
      }),
    )

    const admin = await renderList({ name: 'qb-main', type: 'qbittorrent' }, { superUser: true })
    await screen.findByTestId('pause-all')
    expect(screen.queryByTestId('netdisk-rate-limit')).not.toBeInTheDocument()
    admin.unmount()

    await renderList({ name: 'netdisk-main', type: 'netdisk' }, { superUser: false })
    await screen.findByTestId('pause-all')
    expect(screen.queryByTestId('netdisk-rate-limit')).not.toBeInTheDocument()
    expect(requested).not.toHaveBeenCalled()
  })

  it('hides the scheduled badge and shows an unchecked switch when the schedule is disabled', async () => {
    server.use(
      http.get(rateLimitUrl, () =>
        apiJson(rateLimitData({ schedule_enabled: false, scheduled: true, effective_limit_kb: 10240 })),
      ),
    )
    await renderList({ name: 'netdisk-main', type: 'netdisk' }, { superUser: true, response: [] })

    const scheduleSwitch = await screen.findByRole('switch', { name: '采用按时段限速' })
    expect(scheduleSwitch).toHaveAttribute('aria-checked', 'false')
    expect(screen.queryByTestId('netdisk-rate-limit-scheduled')).not.toBeInTheDocument()
  })

  it('saves only schedule_enabled, ignores double clicks and keeps unsaved input', async () => {
    let calls = 0
    const bodies: unknown[] = []
    let releasePut = () => {}
    const putGate = new Promise<void>(resolve => {
      releasePut = resolve
    })
    server.use(
      http.get(rateLimitUrl, () => apiJson(rateLimitData())),
      http.put(rateLimitUrl, async ({ request }) => {
        calls += 1
        bodies.push(await request.json())
        await putGate
        return apiJson(
          rateLimitData({
            schedule_enabled: false,
            scheduled: false,
            effective_limit_kb: 10240,
          }),
        )
      }),
    )
    await renderList({ name: 'netdisk-main', type: 'netdisk' }, { superUser: true, response: [] })

    const input = await screen.findByLabelText('全局下载限速')
    await fireEvent.update(input, '7.5')
    const scheduleSwitch = screen.getByRole('switch', { name: '采用按时段限速' })
    await fireEvent.click(scheduleSwitch)
    await waitFor(() => expect(calls).toBe(1))
    expect(bodies).toEqual([{ schedule_enabled: false }])
    expect(scheduleSwitch).toBeDisabled()
    expect(input).toHaveValue(7.5)

    await fireEvent.click(scheduleSwitch)
    releasePut()

    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('按时段限速设置已更新'))
    expect(calls).toBe(1)
    expect(scheduleSwitch).toHaveAttribute('aria-checked', 'false')
    expect(scheduleSwitch).toBeEnabled()
    expect(input).toHaveValue(7.5)
    expect(screen.queryByTestId('netdisk-rate-limit-scheduled')).not.toBeInTheDocument()
  })

  it('turns the schedule back on and restores the badge from the server response', async () => {
    const bodies: unknown[] = []
    server.use(
      http.get(rateLimitUrl, () =>
        apiJson(rateLimitData({ schedule_enabled: false, scheduled: false, effective_limit_kb: 10240 })),
      ),
      http.put(rateLimitUrl, async ({ request }) => {
        bodies.push(await request.json())
        return apiJson(rateLimitData({ schedule_enabled: true, scheduled: true, effective_limit_kb: 5120 }))
      }),
    )
    await renderList({ name: 'netdisk-main', type: 'netdisk' }, { superUser: true, response: [] })

    const scheduleSwitch = await screen.findByRole('switch', { name: '采用按时段限速' })
    expect(scheduleSwitch).toHaveAttribute('aria-checked', 'false')
    await fireEvent.click(scheduleSwitch)

    await waitFor(() => expect(bodies).toEqual([{ schedule_enabled: true }]))
    await waitFor(() => expect(scheduleSwitch).toHaveAttribute('aria-checked', 'true'))
    expect(screen.getByTestId('netdisk-rate-limit-scheduled')).toHaveTextContent('5 MB/s')
    expect(toastMocks.success).toHaveBeenCalledWith('按时段限速设置已更新')
  })

  it('keeps the original switch state and input when saving the schedule fails', async () => {
    server.use(
      http.get(rateLimitUrl, () => apiJson(rateLimitData())),
      http.put(rateLimitUrl, () => apiFailureJson('nope', null, { status: 500 })),
    )
    await renderList({ name: 'netdisk-main', type: 'netdisk' }, { superUser: true, response: [] })

    const input = await screen.findByLabelText('全局下载限速')
    await fireEvent.update(input, '7.5')
    const scheduleSwitch = screen.getByRole('switch', { name: '采用按时段限速' })
    expect(scheduleSwitch).toHaveAttribute('aria-checked', 'true')
    await fireEvent.click(scheduleSwitch)

    await waitFor(() => expect(toastMocks.error).toHaveBeenCalledWith('按时段限速设置保存失败，请重试'))
    expect(toastMocks.success).not.toHaveBeenCalled()
    expect(scheduleSwitch).toHaveAttribute('aria-checked', 'true')
    expect(scheduleSwitch).toBeEnabled()
    expect(input).toHaveValue(7.5)
    expect(screen.getByTestId('netdisk-rate-limit-scheduled')).toHaveTextContent('5 MB/s')
  })

  it('saves MB/s as integer KB/s, ignores double clicks, and applies the server response', async () => {
    let calls = 0
    const bodies: unknown[] = []
    let releasePut = () => {}
    const putGate = new Promise<void>(resolve => {
      releasePut = resolve
    })
    server.use(
      http.get(rateLimitUrl, () => apiJson(rateLimitData({ scheduled: false, effective_limit_kb: 10240 }))),
      http.put(rateLimitUrl, async ({ request }) => {
        calls += 1
        bodies.push(await request.json())
        await putGate
        return apiJson(rateLimitData({ rate_limit_kb: 3072, effective_limit_kb: 3072, scheduled: false }))
      }),
    )
    await renderList({ name: 'netdisk-main', type: 'netdisk' }, { superUser: true, response: [] })

    const input = await screen.findByLabelText('全局下载限速')
    await fireEvent.update(input, '2.5')
    const button = screen.getByTestId('netdisk-rate-limit-save')
    await fireEvent.click(button)
    await waitFor(() => expect(calls).toBe(1))
    expect(bodies).toEqual([{ rate_limit_kb: 2560 }])
    expect(button).toBeDisabled()
    expect(button).toHaveTextContent('应用中')
    expect(screen.getByTestId('rate-limit-preset-10')).toBeDisabled()
    expect(input).toHaveValue(2.5)

    await fireEvent.click(button)
    releasePut()

    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('全局下载限速已更新'))
    expect(button).toHaveTextContent('已应用')
    expect(calls).toBe(1)
    expect(input).toHaveValue(3)
  })

  it('keeps the input on save failure and reports an error without success feedback', async () => {
    server.use(
      http.get(rateLimitUrl, () => apiJson(rateLimitData({ scheduled: false, effective_limit_kb: 10240 }))),
      http.put(rateLimitUrl, () => apiFailureJson('nope', null, { status: 500 })),
    )
    await renderList({ name: 'netdisk-main', type: 'netdisk' }, { superUser: true, response: [] })

    const input = await screen.findByLabelText('全局下载限速')
    await fireEvent.update(input, '7.5')
    const button = screen.getByTestId('netdisk-rate-limit-save')
    await fireEvent.click(button)

    await waitFor(() => expect(toastMocks.error).toHaveBeenCalledWith('全局下载限速保存失败，请重试'))
    expect(toastMocks.success).not.toHaveBeenCalled()
    expect(input).toHaveValue(7.5)
    expect(input).toBeEnabled()
    expect(button).toHaveTextContent('应用')
    expect(button).not.toHaveTextContent('已应用')
  })

  it('rejects an invalid value without a request and allows saving zero as unlimited', async () => {
    const bodies: unknown[] = []
    server.use(
      http.get(rateLimitUrl, () => apiJson(rateLimitData({ scheduled: false, effective_limit_kb: 10240 }))),
      http.put(rateLimitUrl, async ({ request }) => {
        bodies.push(await request.json())
        return apiJson(rateLimitData({ rate_limit_kb: 0, effective_limit_kb: 0, scheduled: false }))
      }),
    )
    await renderList({ name: 'netdisk-main', type: 'netdisk' }, { superUser: true, response: [] })

    const input = await screen.findByLabelText('全局下载限速')
    await fireEvent.update(input, '-1')
    await fireEvent.click(screen.getByTestId('netdisk-rate-limit-save'))
    await waitFor(() => expect(toastMocks.error).toHaveBeenCalledWith('请输入不小于 0 的限速值'))
    expect(bodies).toEqual([])

    await fireEvent.update(input, '0')
    await fireEvent.click(screen.getByTestId('netdisk-rate-limit-save'))
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('全局下载限速已更新'))
    expect(bodies).toEqual([{ rate_limit_kb: 0 }])
    expect(input).toHaveValue(0)
  })

  it('offers quick presets, selects the value on focus and applies with Enter', async () => {
    const bodies: unknown[] = []
    server.use(
      http.get(rateLimitUrl, () => apiJson(rateLimitData({ scheduled: false, effective_limit_kb: 10240 }))),
      http.put(rateLimitUrl, async ({ request }) => {
        bodies.push(await request.json())
        return apiJson(rateLimitData({ rate_limit_kb: 20480, effective_limit_kb: 20480, scheduled: false }))
      }),
    )
    await renderList({ name: 'netdisk-main', type: 'netdisk' }, { superUser: true, response: [] })

    const input = (await screen.findByLabelText('全局下载限速')) as HTMLInputElement
    expect(input).toHaveAttribute('type', 'number')
    const select = vi.spyOn(input, 'select')
    await fireEvent.focus(input)
    expect(select).toHaveBeenCalledOnce()
    expect(input).toHaveAttribute('type', 'text')
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe(2)
    await fireEvent.blur(input)
    expect(input).toHaveAttribute('type', 'number')

    const preset = screen.getByTestId('rate-limit-preset-20')
    expect(preset).toHaveTextContent('20 MB/s')
    expect(preset).toHaveAttribute('aria-label', '将限速设为 20 MB/s')
    expect(preset).toHaveAttribute('aria-pressed', 'false')
    await fireEvent.click(preset)

    await waitFor(() => expect(input).toHaveValue('20'))
    expect(input).toHaveAttribute('type', 'text')
    expect(input.selectionStart).toBe(0)
    expect(input.selectionEnd).toBe(2)
    expect(preset).toHaveAttribute('aria-pressed', 'true')
    expect(bodies).toEqual([])
    await fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => expect(bodies).toEqual([{ rate_limit_kb: 20480 }]))
    await waitFor(() => expect(toastMocks.success).toHaveBeenCalledWith('全局下载限速已更新'))
    expect(screen.getByTestId('netdisk-rate-limit-save')).toHaveTextContent('已应用')
  })

  it('fills zero from the unlimited preset and clears feedback when edited again', async () => {
    const bodies: unknown[] = []
    server.use(
      http.get(rateLimitUrl, () => apiJson(rateLimitData({ scheduled: false, effective_limit_kb: 10240 }))),
      http.put(rateLimitUrl, async ({ request }) => {
        bodies.push(await request.json())
        return apiJson(rateLimitData({ rate_limit_kb: 0, effective_limit_kb: 0, scheduled: false }))
      }),
    )
    await renderList({ name: 'netdisk-main', type: 'netdisk' }, { superUser: true, response: [] })

    const input = await screen.findByLabelText('全局下载限速')
    const button = screen.getByTestId('netdisk-rate-limit-save')
    const unlimited = screen.getByTestId('rate-limit-preset-0')
    expect(unlimited).toHaveTextContent('不限速')
    expect(unlimited).toHaveAttribute('aria-label', '设为不限速')
    await fireEvent.click(unlimited)
    await waitFor(() => expect(input).toHaveValue('0'))
    await fireEvent.click(button)

    await waitFor(() => expect(bodies).toEqual([{ rate_limit_kb: 0 }]))
    await waitFor(() => expect(button).toHaveTextContent('已应用'))

    await fireEvent.update(input, '3.5')
    expect(button).toHaveTextContent('应用')
    expect(button).not.toHaveTextContent('已应用')
  })

  it('returns the apply button to its idle state after the saved feedback window', async () => {
    server.use(
      http.get(rateLimitUrl, () => apiJson(rateLimitData({ scheduled: false, effective_limit_kb: 10240 }))),
      http.put(rateLimitUrl, () =>
        apiJson(rateLimitData({ rate_limit_kb: 10240, effective_limit_kb: 10240, scheduled: false })),
      ),
    )
    await renderList({ name: 'netdisk-main', type: 'netdisk' }, { superUser: true, response: [] })

    const button = await screen.findByTestId('netdisk-rate-limit-save')
    await fireEvent.click(button)
    await waitFor(() => expect(button).toHaveTextContent('已应用'))

    await waitFor(() => expect(button).not.toHaveClass('is-saved'), { timeout: 3000 })
    expect(button).toHaveTextContent('应用')
  })
})
