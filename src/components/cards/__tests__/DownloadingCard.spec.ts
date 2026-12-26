import type { DownloadingInfo } from '@/api/types'
import DownloadingCard from '@/components/cards/DownloadingCard.vue'
import i18n from '@/plugins/i18n'
import { fireEvent, screen, waitFor } from '@testing-library/vue'
import { renderWithProviders } from '@tests/support/render'
import { readNativeCardMenu } from '@tests/support/nativeCardMenu'
import { nativeCardMenus } from '@/native/card'
import { deleteDownloadHandler, downloadActionHandler } from '@tests/support/msw/handlers/download'
import { server } from '@tests/support/msw/server'
import { defineComponent, h } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
}))

vi.mock('@/composables/useConfirm', () => ({
  useConfirm: () => mocks.confirm,
}))

/** 扩展卡片会消费但公共下载类型尚未声明的站点字段。 */
interface DownloadingCardInfo extends DownloadingInfo {
  site_name?: string
  trackers?: string[]
}

/** 创建可按用例覆盖字段的下载任务数据。 */
function downloading(overrides: Partial<DownloadingCardInfo> = {}): DownloadingCardInfo {
  return {
    dlspeed: '2 MiB',
    hash: 'hash-1',
    left_time: '1 小时',
    media: {
      episode: 'E02',
      poster: 'https://images.example.com/poster.jpg',
      season: 'S01',
      title: '测试媒体',
    },
    name: 'fallback-name',
    progress: 40,
    season_episode: 'S01E02',
    size: 1024,
    state: 'downloading',
    title: '下载任务标题',
    upspeed: '1 MiB',
    ...overrides,
  }
}

/** 使用生产插件和指定下载器渲染下载任务卡片。 */
async function renderCard(info = downloading(), downloaderName = 'qb-main', globalImageCache = false) {
  return renderWithProviders(DownloadingCard, {
    initialState: {
      globalSettings: {
        data: { GLOBAL_IMAGE_CACHE: globalImageCache },
        initialized: true,
        loading: false,
      },
    },
    props: { downloaderName, info },
  })
}

/** 获取卡片的继续/暂停、设置和删除操作按钮。 */
function actionButtons(container: Element) {
  const buttons = [...container.querySelectorAll<HTMLButtonElement>('.v-card-actions button')]
  expect(buttons).toHaveLength(3)
  return { deleteButton: buttons[2]!, settingsButton: buttons[1]!, toggleButton: buttons[0]! }
}

beforeEach(() => {
  mocks.confirm.mockReset().mockResolvedValue(true)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('DownloadingCard display and pause state', () => {
  it('reuses the inline download action and revokes selections when its task identity changes', async () => {
    const { container, rerender } = await renderCard()
    const root = container.querySelector('.downloading-card')!
    const menu = readNativeCardMenu(root)!
    expect(menu.items.map(item => item.id)).toEqual(['action-toggle', 'action-settings', 'action-delete'])
    expect(menu.items[0]).toMatchObject({ title: '暂停', icon: 'mdi-pause', color: 'info', enabled: true })
    expect(actionButtons(container).settingsButton).toBeEnabled()
    await rerender({ downloaderName: 'qb-main', info: downloading({ state: 'stopped' }) })
    expect(await nativeCardMenus.menus.select(menu.presentationId, 'action-toggle', () => {})).toBe(false)
    const paused = readNativeCardMenu(root)!
    expect(paused.items[0]).toMatchObject({ title: '继续', icon: 'mdi-play', color: 'warning' })
    await rerender({ downloaderName: 'qb-main', info: downloading({ hash: 'replacement-task' }) })
    expect(await nativeCardMenus.menus.select(paused.presentationId, 'action-delete', () => {})).toBe(false)
    expect(mocks.confirm).not.toHaveBeenCalled()
  })

  it('renders task metadata, progress, speed and the current download state', async () => {
    const { container } = await renderCard()

    expect(screen.getByText(/测试媒体/)).toBeInTheDocument()
    expect(screen.getByText(/S01 E02/)).toBeInTheDocument()
    expect(screen.getByText('下载任务标题')).toBeInTheDocument()
    expect(screen.getByText('剩余 1 小时')).toBeInTheDocument()
    expect(container.querySelector('.v-card-text .v-progress-linear')).toBeInTheDocument()
    expect(container.querySelector('.downloading-card__progress')).toHaveClass('downloading-card__progress--active')
  })

  it.each(['1分26秒', '1小时20分', '2天3小时', '999天23时59分59秒'])(
    'exposes the complete remaining time %s without changing the task actions',
    async leftTime => {
      const { container } = await renderCard(downloading({ left_time: ` ${leftTime} ` }))

      const remainingTime = screen.getByTitle(`剩余 ${leftTime}`)
      expect(remainingTime).toHaveTextContent(`剩余 ${leftTime}`)
      expect(remainingTime).toBeVisible()
      expect(actionButtons(container).toggleButton).toHaveAccessibleName('暂停')
      expect(actionButtons(container).settingsButton).toBeEnabled()
      expect(actionButtons(container).deleteButton).toBeEnabled()
    },
  )

  it('updates the complete time hint with polling and removes it when no estimate is available', async () => {
    const { rerender } = await renderCard(downloading({ left_time: '1分26秒' }))

    expect(screen.getByTitle('剩余 1分26秒')).toBeVisible()
    await rerender({ info: downloading({ left_time: '58秒' }) })
    expect(screen.queryByTitle('剩余 1分26秒')).not.toBeInTheDocument()
    expect(screen.getByTitle('剩余 58秒')).toBeVisible()

    for (const leftTime of ['--', '', ' ']) {
      await rerender({ info: downloading({ left_time: leftTime }) })
      expect(screen.queryByTitle(/^剩余 /)).not.toBeInTheDocument()
    }
  })

  it('localizes the complete time hint and removes it while the task is paused', async () => {
    const { rerender } = await renderCard(downloading({ left_time: '2 days 3 hours' }))
    i18n.global.locale.value = 'en-US'

    expect(await screen.findByTitle('2 days 3 hours left')).toBeVisible()
    expect(screen.getByRole('progressbar', { name: 'Downloading' })).toBeInTheDocument()

    await rerender({ info: downloading({ left_time: '2 days 3 hours', state: 'stopped' }) })
    expect(screen.queryByTitle('2 days 3 hours left')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Resume' })).toBeEnabled()
  })

  it('falls back to the task name and season string when media recognition is incomplete', async () => {
    const { container } = await renderCard(
      downloading({
        media: {},
        name: '未识别任务',
        progress: 0,
        season_episode: 'S03E04',
        state: 'stopped',
      }),
    )

    expect(screen.getByText(/未识别任务/)).toBeInTheDocument()
    expect(screen.getByText(/S03E04/)).toBeInTheDocument()
    // 0% 任务同样展示进度与状态，避免刚添加或等待元数据的任务看不出状态。
    expect(container.querySelector('.v-card-text .v-progress-linear')).toBeInTheDocument()
    expect(container.querySelector('.downloading-card__progress')).toHaveTextContent('已暂停')
    expect(container.querySelector('.downloading-card__progress')).toHaveTextContent('0%')
  })

  it('normalizes media types, progress bounds, speeds and missing metadata', async () => {
    const { container, rerender } = await renderCard(
      downloading({
        dlspeed: ' 3 MiB/s ',
        left_time: ' ',
        media: { title: '英文电影类型', type: 'movie' },
        progress: 101,
        size: 0,
        upspeed: ' ',
      }),
    )

    expect(container.querySelector('.downloading-card__meta')).toHaveTextContent('电影')
    expect(container.querySelector('.downloading-card__progress')).toHaveTextContent('100%')
    // 下载器未给出剩余时间时不再展示 “--” 占位。
    expect(container.querySelector('.downloading-card__progress-remaining')).not.toBeInTheDocument()
    expect(container.querySelector('.downloading-card__speeds')).toHaveTextContent('3 MiB/s')
    expect(container.querySelector('.downloading-card__speeds')).toHaveTextContent('0 B/s')
    expect(container.querySelector('.downloading-card__meta')).toHaveTextContent('0.00 B')
    expect(container.querySelector('.downloading-card__speed--download')).not.toHaveClass(
      'downloading-card__speed--idle',
    )
    expect(container.querySelector('.downloading-card__speed--upload')).toHaveClass('downloading-card__speed--idle')

    for (const [type, label] of [
      ['电影', '电影'],
      ['tv', '电视剧'],
      ['电视剧', '电视剧'],
      ['纪录片', '纪录片'],
    ]) {
      await rerender({
        downloaderName: 'qb-main',
        info: downloading({ media: { title: `${type}标题`, type }, progress: -1 }),
      })
      expect(container.querySelector('.downloading-card__meta')).toHaveTextContent(label)
      expect(container.querySelector('.downloading-card__progress')).toHaveTextContent('0%')
    }

    await rerender({
      downloaderName: 'qb-main',
      info: downloading({
        dlspeed: undefined,
        media: { title: '无类型电影' },
        progress: Number.NaN,
        season_episode: undefined,
        upspeed: '1 MiB/s',
      }),
    })
    expect(container.querySelector('.downloading-card__meta')).toHaveTextContent('电影')
    expect(container.querySelector('.downloading-card__speeds')).toHaveTextContent('0 B/s')
    expect(container.querySelector('.downloading-card__speeds')).toHaveTextContent('1 MiB/s')
    expect(container.querySelector('.downloading-card__speed--download')).toHaveClass('downloading-card__speed--idle')
    expect(container.querySelector('.downloading-card__speed--upload')).not.toHaveClass('downloading-card__speed--idle')

    await rerender({
      downloaderName: 'qb-main',
      info: downloading({ media: { season: 'S02' }, name: '', season_episode: undefined, title: '任务标题回退' }),
    })
    expect(container.querySelector('.downloading-card__meta')).toHaveTextContent('电视剧')
    expect(container.querySelector('.downloading-card__title')).toHaveTextContent('任务标题回退')

    await rerender({ downloaderName: '', info: undefined })
    expect(container.querySelector('.downloading-card__title')).toHaveTextContent('未知')
    expect(container.querySelectorAll('.downloading-card__meta-item')).toHaveLength(1)
  })

  it('uses download state as the progress emphasis', async () => {
    const { container, rerender } = await renderCard()

    expect(container.querySelector('.downloading-card__progress')).toHaveClass('downloading-card__progress--active')
    expect(screen.getByRole('progressbar', { name: '下载中' })).toBeInTheDocument()

    await rerender({
      downloaderName: 'qb-main',
      info: downloading({ state: 'stopped' }),
    })

    expect(container.querySelector('.downloading-card__progress')).toHaveClass('downloading-card__progress--paused')
    expect(screen.getByRole('progressbar', { name: '已暂停' })).toBeInTheDocument()
    expect(actionButtons(container).toggleButton).toHaveAccessibleName('继续')
  })

  it('renders retry_wait as waiting for automatic gap fill instead of paused', async () => {
    i18n.global.locale.value = 'zh-CN'
    const nextRetryAt = new Date(2026, 11, 26, 11, 23, 57).getTime() / 1000
    const { container } = await renderCard(
      downloading({ state: 'retry_wait', retry_count: 1, next_retry_at: nextRetryAt, progress: 12.61 }),
    )
    const time = new Date(nextRetryAt * 1000).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    })

    expect(container.querySelector('.downloading-card__progress')).toHaveTextContent(
      `等待自动补缺 ${time}（第 2/3 轮）`,
    )
    expect(container.querySelector('.downloading-card__progress')).not.toHaveTextContent('已暂停')
    expect(screen.getByRole('progressbar', { name: `等待自动补缺 ${time}（第 2/3 轮）` })).toBeInTheDocument()
    expect(actionButtons(container).toggleButton).toHaveAccessibleName('立即重试')
    expect(readNativeCardMenu(container.querySelector('.downloading-card')!)!.items[0]).toMatchObject({
      title: '立即重试',
    })
  })

  it('never reports an unfinished task as complete and hides remaining time while paused', async () => {
    const { container, rerender } = await renderCard(downloading({ progress: 99.6 }))

    expect(container.querySelector('.downloading-card__progress')).toHaveTextContent('99%')

    await rerender({ downloaderName: 'qb-main', info: downloading({ progress: 50, state: 'stopped' }) })
    expect(container.querySelector('.downloading-card__progress-remaining')).not.toBeInTheDocument()
  })

  it('shows the torrent name only when it differs from the displayed title', async () => {
    const { container, rerender } = await renderCard(
      downloading({ media: {}, name: '', title: 'Release.2026.1080p.mkv' }),
    )

    expect(container.querySelector('.downloading-card__title')).toHaveTextContent('Release.2026.1080p.mkv')
    expect(container.querySelector('.downloading-card__torrent-title')).not.toBeInTheDocument()

    await rerender({ downloaderName: 'qb-main', info: downloading() })
    expect(container.querySelector('.downloading-card__torrent-title')).toHaveTextContent('下载任务标题')
  })

  it('keeps torrent size visible while resolving explicit site names and tracker hostnames', async () => {
    const { container, rerender } = await renderCard(downloading({ site_name: '  M-Team  ' }))

    const heading = container.querySelector('.downloading-card__heading')!
    const metaContainer = container.querySelector('.downloading-card__meta')!
    const metaItems = [...metaContainer.querySelectorAll('.downloading-card__meta-item')]

    expect(heading.nextElementSibling).toBe(metaContainer)
    expect(metaItems.map(item => item.textContent?.trim())).toEqual(['电视剧', '1.00 KB', 'M-Team'])
    expect(metaContainer.querySelector('.v-chip')).not.toBeInTheDocument()

    await rerender({
      downloaderName: 'qb-main',
      info: downloading({ media: { ...downloading().media, site_name: '媒体站点' }, site_name: undefined }),
    })
    expect(container.querySelector('.downloading-card__meta')).toHaveTextContent('媒体站点')

    await rerender({
      downloaderName: 'qb-main',
      info: downloading({
        media: downloading().media,
        site_name: undefined,
        trackers: ['', 'not-a-url', 'https://www.tracker.example.com/announce?passkey=secret'],
      }),
    })
    expect(container.querySelector('.downloading-card__meta')).toHaveTextContent('tracker.example.com')
    expect(container).not.toHaveTextContent('passkey')
    expect(container).not.toHaveTextContent('secret')
  })

  it('drops the poster column entirely when no poster is available', async () => {
    const { container, rerender } = await renderCard()

    expect(container.querySelector('.downloading-card__image')).toBeInTheDocument()
    expect(container.querySelector('.downloading-card--no-image')).not.toBeInTheDocument()
    expect(container.querySelector('.downloading-card__type-badge')).not.toBeInTheDocument()

    await rerender({
      downloaderName: 'qb-main',
      info: downloading({ media: { backdrop: 'https://images.example.com/backdrop.jpg' } }),
    })

    expect(container.querySelector('.downloading-card__poster')).not.toBeInTheDocument()
    expect(container.querySelector('.downloading-card--no-image')).toBeInTheDocument()
    expect(container.querySelector('.downloading-card__type-badge')).toBeInTheDocument()
  })

  it('uses the global backend cache for recognized poster images', async () => {
    const ImageStub = defineComponent({
      name: 'VImg',
      inheritAttrs: false,
      props: { src: String },
      setup: props => () => h('img', { src: props.src }),
    })
    const { container } = await renderWithProviders(DownloadingCard, {
      global: { stubs: { VImg: ImageStub } },
      initialState: {
        globalSettings: {
          data: { GLOBAL_IMAGE_CACHE: true },
          initialized: true,
          loading: false,
        },
      },
      props: { downloaderName: 'qb-main', info: downloading() },
    })
    const image = container.querySelector<HTMLImageElement>('img')

    expect(image?.src).toContain('system/cache/image?url=')
    expect(image?.src).toContain(encodeURIComponent(downloading().media.poster!))
  })

  it('hides a failed poster and retries when the task receives a new poster', async () => {
    const VImgStub = defineComponent({
      name: 'VImg',
      emits: ['error'],
      /** 提供可由用例主动触发失败事件的图片替身。 */
      setup(_props, { emit }) {
        return () => h('button', { 'aria-label': '图片加载失败', onClick: () => emit('error') })
      },
    })
    const { container, rerender } = await renderWithProviders(DownloadingCard, {
      props: { downloaderName: 'qb-main', info: downloading() },
      global: { stubs: { VImg: VImgStub } },
    })

    await fireEvent.click(screen.getByRole('button', { name: '图片加载失败' }))
    await waitFor(() => expect(container.querySelector('.downloading-card--no-image')).toBeInTheDocument())

    await rerender({
      downloaderName: 'qb-main',
      info: downloading({ media: { ...downloading().media, poster: 'https://images.example.com/new-poster.jpg' } }),
    })
    await waitFor(() => expect(screen.getByRole('button', { name: '图片加载失败' })).toBeInTheDocument())
  })

  it('applies the shared lift state to the outer shell on hover', async () => {
    const { container } = await renderCard()
    const hoverArea = container.querySelector('.downloading-card-hover-area')!
    const shell = container.querySelector('.downloading-card-shell')!

    await fireEvent.mouseEnter(hoverArea)
    await waitFor(() => expect(shell).toHaveClass('app-hover-lift-card--hovering'))

    await fireEvent.mouseLeave(hoverArea)
    await waitFor(() => expect(shell).not.toHaveClass('app-hover-lift-card--hovering'))
  })

  it('uses the current operation and downloader name, changing state only on business success', async () => {
    const stopRequested = vi.fn()
    const startRequested = vi.fn()
    server.use(
      downloadActionHandler('stop', 'hash-1', { success: false }, 200, stopRequested),
      downloadActionHandler('start', 'hash-1', { success: true }, 200, startRequested),
    )
    const { container, rerender } = await renderCard()
    const { toggleButton } = actionButtons(container)

    await fireEvent.click(toggleButton)
    await waitFor(() => expect(stopRequested).toHaveBeenCalledOnce())
    expect(stopRequested.mock.calls[0][0].searchParams.get('name')).toBe('qb-main')
    await fireEvent.click(toggleButton)
    await waitFor(() => expect(stopRequested).toHaveBeenCalledTimes(2))

    await rerender({ downloaderName: 'transmission', info: downloading({ state: 'stopped' }) })
    await fireEvent.click(toggleButton)
    await waitFor(() => expect(startRequested).toHaveBeenCalledOnce())
    expect(startRequested.mock.calls[0][0].searchParams.get('name')).toBe('transmission')
    await fireEvent.click(toggleButton)
    await waitFor(() => expect(stopRequested).toHaveBeenCalledTimes(3))
  })

  it('offers advanced settings without displacing pause and delete actions', async () => {
    const { container } = await renderCard()
    const { deleteButton, settingsButton, toggleButton } = actionButtons(container)

    expect(toggleButton).toHaveAccessibleName('暂停')
    expect(settingsButton).toHaveAccessibleName('高级设置')
    expect(deleteButton).toHaveAccessibleName('删除')
  })

  it('keeps the current state when the pause request fails at the HTTP boundary', async () => {
    server.use(downloadActionHandler('stop', 'hash-1', { success: false }, 503))
    const { container } = await renderCard()

    await fireEvent.click(actionButtons(container).toggleButton)

    await waitFor(() => expect(console.error).toHaveBeenCalled())
  })
})

describe('DownloadingCard deletion', () => {
  it('opens only one confirmation while the user decision is pending', async () => {
    let resolveConfirm: (value: boolean) => void = () => {}
    mocks.confirm.mockReturnValue(
      new Promise<boolean>(resolve => {
        resolveConfirm = resolve
      }),
    )
    const { container } = await renderCard()
    const { deleteButton } = actionButtons(container)

    await fireEvent.click(deleteButton)
    await fireEvent.click(deleteButton)

    expect(mocks.confirm).toHaveBeenCalledOnce()
    resolveConfirm(false)
  })

  it('explains the destructive scope and does not request deletion when confirmation is cancelled', async () => {
    const requested = vi.fn()
    mocks.confirm.mockResolvedValue(false)
    server.use(deleteDownloadHandler('hash-1', { success: true }, 200, requested))
    const { container } = await renderCard()

    await fireEvent.click(actionButtons(container).deleteButton)

    await waitFor(() =>
      expect(mocks.confirm).toHaveBeenCalledWith({
        type: 'warn',
        title: '确认',
        content: '确认从下载器删除任务“下载任务标题”及对应下载文件吗？',
        confirmText: '删除',
      }),
    )
    expect(requested).not.toHaveBeenCalled()
    expect(container.querySelector('.downloading-card')).toBeInTheDocument()
  })

  it('keeps the card visible when HTTP 200 reports business failure', async () => {
    const requested = vi.fn()
    server.use(deleteDownloadHandler('hash-1', { success: false, message: '任务仍在运行' }, 200, requested))
    const { container } = await renderCard()

    await fireEvent.click(actionButtons(container).deleteButton)

    await waitFor(() => expect(requested).toHaveBeenCalledOnce())
    expect(requested.mock.calls[0][0].searchParams.get('name')).toBe('qb-main')
    expect(container.querySelector('.downloading-card')).toBeInTheDocument()
  })

  it('hides the card only after business success', async () => {
    server.use(deleteDownloadHandler('hash-1', { success: true }))
    const { container } = await renderCard()

    await fireEvent.click(actionButtons(container).deleteButton)

    await waitFor(() => expect(container.querySelector('.downloading-card')).not.toBeInTheDocument())
  })

  it('keeps the card visible when deletion fails at the HTTP boundary', async () => {
    server.use(deleteDownloadHandler('hash-1', { success: false }, 503))
    const { container } = await renderCard()

    await fireEvent.click(actionButtons(container).deleteButton)

    await waitFor(() => expect(console.error).toHaveBeenCalled())
    expect(container.querySelector('.downloading-card')).toBeInTheDocument()
  })
})

describe('DownloadingCard netdisk source and failure state', () => {
  it('shows the netdisk platform with the share code instead of the raw share title', async () => {
    await renderCard(downloading({ netdisk_platform: 'xunlei', share_code: 'VP5RkWv5', title: 'xunlei:VP5RkWv5' }))

    expect(screen.getByText(/迅雷：/)).toBeInTheDocument()
    expect(screen.getByText(/VP5RkWv5/)).toBeInTheDocument()
    expect(screen.queryByText('xunlei:VP5RkWv5')).not.toBeInTheDocument()
  })

  it('keeps the failure reason in a tooltip so cards keep the same height', async () => {
    const { container } = await renderCard(
      downloading({
        state: 'error',
        error: '分片 3 重试次数超限：连接超时',
        netdisk_platform: 'quark',
        share_code: 'abc123',
      }),
    )

    expect(screen.getByText('下载失败')).toBeInTheDocument()
    // 失败原因只在悬停提示里，卡片正文不再为它预留高度。
    expect(container.textContent).not.toContain('分片 3 重试次数超限：连接超时')
    expect(container.querySelector('.downloading-card__error')).toBeNull()
    expect(container.querySelector('.downloading-card__progress-state')).toHaveClass(
      'downloading-card__progress-state--has-error',
    )
    expect(container.querySelector('.downloading-card__progress')).toHaveClass('downloading-card__progress--failed')
    expect(actionButtons(container).toggleButton).toHaveAccessibleName('重试')
  })

  it('links the highlighted share code to the netdisk share url', async () => {
    await renderCard(
      downloading({
        netdisk_platform: 'uc',
        share_code: '5bef20233b194',
        share_url: 'https://drive.uc.cn/s/5bef20233b194',
        title: 'uc:5bef20233b194',
      }),
    )

    expect(screen.getByText(/UC：/)).toBeInTheDocument()
    const link = screen.getByRole('link', { name: '5bef20233b194' })
    expect(link).toHaveAttribute('href', 'https://drive.uc.cn/s/5bef20233b194')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveClass('downloading-card__share-link')
  })
})

describe('DownloadingCard netdisk share link', () => {
  it('test_share_code_renders_link_with_share_url', async () => {
    await renderCard(
      downloading({
        netdisk_platform: 'uc',
        share_code: '5bef20233b194',
        share_url: 'https://drive.uc.cn/s/5bef20233b194',
        title: 'uc:5bef20233b194',
      }),
    )

    const link = screen.getByRole('link', { name: '5bef20233b194' })
    expect(link).toHaveAttribute('href', 'https://drive.uc.cn/s/5bef20233b194')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('test_share_code_builds_url_when_missing', async () => {
    await renderCard(
      downloading({
        netdisk_platform: 'quark',
        share_code: 'abc123',
        share_url: undefined,
        title: 'quark:abc123',
      }),
    )

    const link = screen.getByRole('link', { name: 'abc123' })
    expect(link).toHaveAttribute('href', 'https://pan.quark.cn/s/abc123')
  })

  it('test_name_as_filename_does_not_render_a_link', async () => {
    await renderCard(
      downloading({
        netdisk_platform: 'quark',
        share_code: undefined,
        share_url: undefined,
        name: 'Show.S01E01.mkv',
        title: 'Show.S01E01.mkv',
      }),
    )

    expect(screen.getByText('Show.S01E01.mkv')).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('test_share_url_renders_link_without_share_code', async () => {
    await renderCard(
      downloading({
        netdisk_platform: 'uc',
        share_code: undefined,
        share_url: 'https://drive.uc.cn/s/5bef20233b194',
        name: '5bef20233b194',
        title: 'uc:5bef20233b194',
      }),
    )

    const link = screen.getByRole('link', { name: '5bef20233b194' })
    expect(link).toHaveAttribute('href', 'https://drive.uc.cn/s/5bef20233b194')
  })

  it('test_share_code_plain_text_without_code', async () => {
    await renderCard(
      downloading({
        name: '',
        netdisk_platform: 'quark',
        share_code: '',
        share_url: 'https://pan.quark.cn/s/should-not-render',
        title: 'quark 分享',
      }),
    )

    expect(screen.getByText('夸克')).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('test_share_link_click_stops_propagation', async () => {
    const { container } = await renderCard(
      downloading({
        netdisk_platform: 'baidu',
        share_code: 'abcd',
        share_url: 'https://pan.baidu.com/s/abcd',
        title: 'baidu:abcd',
      }),
    )
    const cardClick = vi.fn()
    container.querySelector('.downloading-card')!.addEventListener('click', cardClick)

    await fireEvent.click(screen.getByRole('link', { name: 'abcd' }))

    expect(cardClick).not.toHaveBeenCalled()
  })
})
