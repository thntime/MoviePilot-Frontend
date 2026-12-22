import type { DownloadDirectory, MediaInfo, TorrentInfo } from '@/api/types'
import AddDownloadDialog from '@/components/dialog/AddDownloadDialog.vue'
import { screen, waitFor } from '@testing-library/vue'
import userEvent from '@testing-library/user-event'
import { server } from '@tests/support/msw/server'
import { renderWithProviders } from '@tests/support/render'
import { seedMediaSourceCatalog } from '@tests/support/msw/handlers/catalog'
import { HttpResponse, http, type JsonBodyType } from 'msw'
import { apiJson } from '@tests/support/msw/response'
import { defineComponent, h, type PropType } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const API_BASE_URL = 'http://localhost/api/v1/'

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  doneNProgress: vi.fn(),
  startNProgress: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))

vi.mock('@/api/nprogress', () => ({
  configureNProgress: vi.fn(),
  doneNProgress: mocks.doneNProgress,
  startNProgress: mocks.startNProgress,
}))

vi.mock('vue-toastification', () => ({
  useToast: () => ({ error: mocks.toastError, success: mocks.toastSuccess }),
}))

vi.mock('@/composables/useConfirm', () => ({
  useConfirm: () => mocks.confirm,
}))

type SelectItem = string | { title: string; value: string }

const SelectStub = defineComponent({
  name: 'NativeSelectStub',
  props: {
    items: { type: Array as PropType<SelectItem[]>, default: () => [] },
    label: String,
    modelValue: { type: String, default: '' },
  },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    const itemLabel = (item: SelectItem) => (typeof item === 'string' ? item : item.title)
    const itemValue = (item: SelectItem) => (typeof item === 'string' ? item : item.value)

    return () =>
      h('label', [
        props.label,
        h(
          'select',
          {
            'aria-label': props.label,
            'value': props.modelValue ?? '',
            'onChange': (event: Event) => emit('update:modelValue', (event.target as HTMLSelectElement).value),
          },
          [
            h('option', { value: '' }, '默认'),
            ...props.items.map(item => h('option', { key: itemValue(item), value: itemValue(item) }, itemLabel(item))),
          ],
        ),
      ])
  },
})

const TextFieldStub = defineComponent({
  name: 'NativeTextFieldStub',
  props: {
    disabled: { type: Boolean, default: false },
    label: String,
    modelValue: { type: String, default: '' },
  },
  emits: ['click:append-inner', 'update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h('label', [
        props.label,
        h('input', {
          'aria-label': props.label,
          'disabled': props.disabled,
          'value': props.modelValue ?? '',
          'onInput': (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value),
        }),
        h('button', { onClick: () => emit('click:append-inner'), type: 'button' }, '查询媒体编号'),
      ])
  },
})

const MediaIdSelectorStub = defineComponent({
  name: 'MediaIdSelector',
  emits: ['close', 'update:modelValue'],
  setup(_props, { emit }) {
    return () =>
      h(
        'button',
        {
          onClick: () => {
            emit('update:modelValue', '1295644')
            emit('close')
          },
          type: 'button',
        },
        '选择媒体编号',
      )
  },
})

const DialogStub = defineComponent({
  name: 'VDialog',
  props: {
    modelValue: { type: Boolean, default: true },
  },
  setup(props, { slots }) {
    return () => (props.modelValue ? h('div', { role: 'dialog' }, slots.default?.()) : null)
  },
})

const DialogCloseButtonStub = defineComponent({
  name: 'VDialogCloseBtn',
  emits: ['click'],
  setup(_props, { emit }) {
    return () => h('button', { onClick: () => emit('click'), type: 'button' }, '关闭')
  },
})

function createDirectory(overrides: Partial<DownloadDirectory> = {}): DownloadDirectory {
  const downloadPath = Object.hasOwn(overrides, 'download_path') ? overrides.download_path : '/downloads/default'
  const storage = Object.hasOwn(overrides, 'storage') ? overrides.storage : 'local'
  const savePath = downloadPath && storage && storage !== 'local' ? `${storage}:${downloadPath}` : downloadPath

  return {
    download_path: downloadPath,
    name: '下载目录',
    priority: 0,
    save_path: savePath,
    storage,
    ...overrides,
  }
}

function createTorrent(overrides: Partial<TorrentInfo> = {}): TorrentInfo {
  return {
    category: 'movie',
    downloadvolumefactor: 1,
    enclosure: 'https://tracker.example/download/goal-6d.torrent',
    freedate: '',
    freedate_diff: '',
    grabs: 3,
    hit_and_run: false,
    media_id: 'tt0060001',
    media_source: 'imdb',
    labels: [],
    peers: 2,
    pri_order: 0,
    seeders: 10,
    site_name: '测试站',
    site_order: 0,
    site_proxy: false,
    size: 1024,
    title: '测试种子',
    uploadvolumefactor: 1,
    volume_factor: '1x',
    ...overrides,
  }
}

function createMedia(overrides: Partial<MediaInfo> = {}): MediaInfo {
  return {
    episode_run_time: [],
    origin_country: [],
    media_id: '6001',
    media_source: 'themoviedb',
    title: '测试电影',
    tmdb_id: 6001,
    type: '电影',
    ...overrides,
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => {
    resolve = done
  })
  return { promise, resolve }
}

function directoriesHandler(directories: DownloadDirectory[]) {
  return http.get(new URL('download/paths', API_BASE_URL).href, () => apiJson(directories))
}

function downloadersHandler(downloaders: Array<{ name: string; type: string }> = []) {
  return http.get(new URL('download/clients', API_BASE_URL).href, () => apiJson(downloaders))
}

function downloadHandler(
  endpoint: 'download/' | 'download/add',
  response: JsonBodyType | Promise<JsonBodyType>,
  status = 200,
  onRequest: (body: unknown) => void | Promise<void> = () => {},
) {
  return http.post(new URL(endpoint, API_BASE_URL).href, async ({ request }) => {
    await onRequest(await request.json())
    const body = await response
    if (status >= 400) return HttpResponse.json(body, { status })
    return HttpResponse.json(body, { status })
  })
}

async function renderDialog({
  directories = [],
  downloaders = [],
  media,
  musicType,
  aiAgentEnabled = false,
  recognizeSource = 'themoviedb',
  torrent = createTorrent(),
}: {
  directories?: DownloadDirectory[]
  downloaders?: Array<{ name: string; type: string }>
  media?: MediaInfo
  musicType?: 'album' | 'recording'
  aiAgentEnabled?: boolean
  recognizeSource?: string
  torrent?: TorrentInfo
} = {}) {
  const events = {
    close: vi.fn(),
    done: vi.fn(),
    error: vi.fn(),
  }
  server.use(directoriesHandler(directories), downloadersHandler(downloaders))
  const result = await renderWithProviders(AddDownloadDialog, {
    global: {
      stubs: {
        AppCombobox: SelectStub,
        AppSelect: SelectStub,
        AppTextField: TextFieldStub,
        MediaIdSelector: MediaIdSelectorStub,
        VCombobox: SelectStub,
        VDialog: DialogStub,
        VDialogCloseBtn: DialogCloseButtonStub,
        VSelect: SelectStub,
        VTextField: TextFieldStub,
      },
    },
    initialState: {
      globalSettings: {
        data: {
          AI_AGENT_ENABLE: aiAgentEnabled,
          RECOGNIZE_SOURCE: recognizeSource,
        },
      },
    },
    props: {
      media,
      musicType,
      modelValue: true,
      onClose: events.close,
      onDone: events.done,
      onError: events.error,
      title: media?.title,
      torrent,
    },
  })

  return { ...result, events, torrent }
}

describe('AddDownloadDialog directories', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    seedMediaSourceCatalog()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  it('uses API-ready paths, removes duplicates, and loads downloaders', async () => {
    await renderDialog({
      directories: [
        createDirectory({ download_path: '/downloads/local', save_path: '/downloads/local' }),
        createDirectory({
          download_path: '/downloads/remote',
          name: '远程目录',
          save_path: 'rclone:/downloads/remote',
          storage: 'rclone',
        }),
        createDirectory({ download_path: '/downloads/remote', name: '重复目录', storage: 'rclone' }),
        createDirectory({ download_path: undefined, name: '无下载路径', save_path: undefined }),
        createDirectory({ download_path: '/downloads/plain', name: '', save_path: '/downloads/plain' }),
      ],
      downloaders: [{ name: '下载器 A', type: 'qbittorrent' }],
    })

    expect(await screen.findByRole('option', { name: '下载目录 (/downloads/local)' })).toBeInTheDocument()
    expect(screen.getAllByRole('option', { name: '远程目录 / 重复目录 (rclone:/downloads/remote)' })).toHaveLength(1)
    expect(screen.getByRole('option', { name: '/downloads/plain' })).toBeInTheDocument()
    expect(await screen.findByRole('option', { name: '下载器 A' })).toBeInTheDocument()
    expect(screen.getByLabelText('保存目录（自动）')).toHaveValue('')
    expect(screen.getByLabelText('下载器（默认）')).toHaveValue('')
  })
})

describe('AddDownloadDialog submissions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    seedMediaSourceCatalog()
    mocks.confirm.mockResolvedValue(false)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  it('emits close from the dialog close button', async () => {
    const user = userEvent.setup()
    const { events } = await renderDialog()

    await user.click(screen.getByRole('button', { name: '关闭' }))

    expect(events.close).toHaveBeenCalledOnce()
  })

  it('submits a directly entered media ID through v-model', async () => {
    const submitted = vi.fn()
    server.use(downloadHandler('download/add', { data: null, message: '', success: true }, 200, submitted))
    const user = userEvent.setup()

    await renderDialog({
      recognizeSource: 'bangumi',
      torrent: createTorrent({ media_id: undefined, media_source: undefined }),
    })

    await user.click(screen.getByRole('button', { name: '显示高级选项' }))
    await user.type(screen.getByLabelText('Bangumi编号'), '24680')
    await user.click(screen.getByRole('button', { name: '开始下载' }))

    await waitFor(() => expect(submitted).toHaveBeenCalledOnce())
    expect(submitted.mock.calls[0][0]).toMatchObject({
      media_id: '24680',
      media_source: 'bangumi',
    })
  })

  it('submits download/add with advanced media ID once and clears pending state on success', async () => {
    const deferred = createDeferred<JsonBodyType>()
    const submitted = vi.fn()
    server.use(downloadHandler('download/add', deferred.promise, 200, submitted))
    const torrent = createTorrent({ media_id: undefined, media_source: undefined })
    const user = userEvent.setup()
    const { events } = await renderDialog({
      directories: [createDirectory({ download_path: '/downloads/remote', storage: 'rclone' })],
      downloaders: [{ name: '下载器 A', type: 'qbittorrent' }],
      recognizeSource: 'douban',
      torrent,
    })

    await screen.findByRole('option', { name: '下载器 A' })
    await screen.findByRole('option', { name: '下载目录 (rclone:/downloads/remote)' })
    await user.selectOptions(screen.getByLabelText('下载器（默认）'), '下载器 A')
    await user.selectOptions(screen.getByLabelText('保存目录（自动）'), 'rclone:/downloads/remote')
    await user.click(screen.getByRole('button', { name: '显示高级选项' }))
    await user.click(screen.getByRole('button', { name: '查询媒体编号' }))
    await user.click(screen.getByRole('button', { name: '选择媒体编号' }))
    const submitButton = screen.getByRole('button', { name: '开始下载' })
    await user.click(submitButton)

    await waitFor(() => expect(submitted).toHaveBeenCalledOnce())
    expect(submitted.mock.calls[0][0]).toEqual({
      downloader: '下载器 A',
      media_id: '1295644',
      media_source: 'douban',
      save_path: 'rclone:/downloads/remote',
      torrent_in: torrent,
    })
    expect(submitButton).toBeDisabled()
    expect(submitButton).toHaveTextContent('下载中...')
    await user.click(submitButton)
    expect(submitted).toHaveBeenCalledOnce()
    expect(mocks.startNProgress).toHaveBeenCalledOnce()

    deferred.resolve({ data: null, message: '', success: true })
    await waitFor(() => expect(events.done).toHaveBeenCalledWith(torrent.enclosure))

    expect(mocks.toastSuccess).toHaveBeenCalledWith('测试站 测试种子 下载成功！')
    expect(mocks.doneNProgress).toHaveBeenCalledOnce()
    expect(submitButton).not.toBeDisabled()
  })

  it('submits the selected album namespace for a music torrent without media context', async () => {
    const submitted = vi.fn()
    server.use(downloadHandler('download/add', { data: null, message: '', success: true }, 200, submitted))
    const user = userEvent.setup()

    await renderDialog({
      recognizeSource: 'themoviedb',
      torrent: createTorrent({
        category: '音乐',
        media_id: undefined,
        media_source: undefined,
        title: '周杰伦 - 叶惠美 FLAC',
      }),
    })

    await user.click(screen.getByRole('button', { name: '显示高级选项' }))
    await user.selectOptions(screen.getByLabelText('音乐实体'), 'album')
    await user.type(screen.getByLabelText('MusicBrainz ID'), '977e6978-139d-425c-bb98-6b0c62d1e45e')
    await user.click(screen.getByRole('button', { name: '开始下载' }))

    await waitFor(() => expect(submitted).toHaveBeenCalledOnce())
    expect(submitted.mock.calls[0][0]).toMatchObject({
      media_id: '977e6978-139d-425c-bb98-6b0c62d1e45e',
      media_source: 'musicbrainz',
      music_type: 'album',
    })
  })

  it('defaults a music torrent to the MusicBrainz source and music type', async () => {
    const user = userEvent.setup()

    await renderDialog({
      recognizeSource: 'themoviedb',
      torrent: createTorrent({ category: '音乐', media_id: undefined, media_source: undefined }),
    })

    await user.click(screen.getByRole('button', { name: '显示高级选项' }))

    expect(screen.getByLabelText('类型')).toHaveValue('音乐')
    expect(screen.getByLabelText('数据源')).toHaveValue('musicbrainz')
    expect(screen.getByLabelText('音乐实体')).toBeInTheDocument()
    expect(screen.getByLabelText('MusicBrainz ID')).toBeEnabled()
  })

  it('submits an unconfirmed album intent even without a media ID or site category', async () => {
    const user = userEvent.setup()
    const submitted = vi.fn()
    server.use(
      http.post('/api/v1/download/add', async ({ request }) => {
        submitted(await request.json())
        return HttpResponse.json({ success: true, data: { download_id: 'album-task' } })
      }),
    )
    await renderDialog({
      musicType: 'album',
      torrent: createTorrent({ category: '未知', media_id: undefined, media_source: undefined }),
    })
    await user.click(screen.getByRole('button', { name: '开始下载' }))
    await waitFor(() => expect(submitted).toHaveBeenCalledOnce())
    const payload = submitted.mock.calls[0][0]
    expect(payload.music_type).toBe('album')
    expect(payload.media_id).toBeUndefined()
    expect(payload.media_source).toBeUndefined()
    expect(payload.media_in).toBeUndefined()
  })

  it('switches the source to MusicBrainz and reveals the entity selector when the music type is picked', async () => {
    const user = userEvent.setup()

    await renderDialog({
      recognizeSource: 'themoviedb',
      torrent: createTorrent({ category: 'movie', media_id: undefined, media_source: undefined }),
    })

    await user.click(screen.getByRole('button', { name: '显示高级选项' }))
    await user.selectOptions(screen.getByLabelText('类型'), '音乐')

    expect(screen.getByLabelText('数据源')).toHaveValue('musicbrainz')
    expect(screen.getByLabelText('音乐实体')).toBeInTheDocument()
    expect(screen.getByLabelText('MusicBrainz ID')).toBeEnabled()
  })

  it('switches the type to music when a music source is selected manually', async () => {
    const user = userEvent.setup()

    await renderDialog({
      recognizeSource: 'themoviedb',
      torrent: createTorrent({ category: 'movie', media_id: undefined, media_source: undefined }),
    })

    await user.click(screen.getByRole('button', { name: '显示高级选项' }))
    await user.selectOptions(screen.getByLabelText('数据源'), 'musicbrainz')

    expect(screen.getByLabelText('类型')).toHaveValue('音乐')
    expect(screen.getByLabelText('音乐实体')).toBeInTheDocument()
  })

  it('keeps the media ID disabled until a media type is selected', async () => {
    const user = userEvent.setup()

    await renderDialog({
      recognizeSource: 'themoviedb',
      torrent: createTorrent({ category: '合集', media_id: undefined, media_source: undefined }),
    })

    await user.click(screen.getByRole('button', { name: '显示高级选项' }))

    expect(screen.getByLabelText('类型')).toHaveValue('')
    expect(screen.getByLabelText('TheMovieDb编号')).toBeDisabled()

    await user.selectOptions(screen.getByLabelText('类型'), '电影')
    expect(screen.getByLabelText('TheMovieDb编号')).toBeEnabled()
  })

  it('clears a stale media ID when the source is switched to avoid reusing the number', async () => {
    const user = userEvent.setup()

    await renderDialog({
      recognizeSource: 'themoviedb',
      torrent: createTorrent({ category: 'movie', media_id: undefined, media_source: undefined }),
    })

    await user.click(screen.getByRole('button', { name: '显示高级选项' }))
    await user.type(screen.getByLabelText('TheMovieDb编号'), '6001')
    await user.selectOptions(screen.getByLabelText('数据源'), 'bangumi')

    expect(screen.getByLabelText('Bangumi编号')).toHaveValue('')
  })

  it('uses the source-native identity carried by a torrent without auxiliary ID fallback', async () => {
    const submitted = vi.fn()
    server.use(downloadHandler('download/add', { data: null, message: '', success: true }, 200, submitted))
    const torrent = createTorrent({ media_id: 'tt0111161', media_source: 'imdb' })
    const user = userEvent.setup()

    await renderDialog({ torrent })
    await user.click(screen.getByRole('button', { name: '开始下载' }))

    await waitFor(() => expect(submitted).toHaveBeenCalledOnce())
    expect(submitted.mock.calls[0][0]).toMatchObject({
      media_id: 'tt0111161',
      media_source: 'imdb',
    })
  })

  it('uses download/ for an existing media without locking unrelated optional fields', async () => {
    const submitted = vi.fn()
    server.use(downloadHandler('download/', { data: null, message: '', success: true }, 200, submitted))
    const media = createMedia()
    const torrent = createTorrent()
    const user = userEvent.setup()
    const { events } = await renderDialog({ media, torrent })

    await user.click(screen.getByRole('button', { name: '开始下载' }))

    await waitFor(() => expect(submitted).toHaveBeenCalledOnce())
    expect(submitted.mock.calls[0][0]).toMatchObject({
      downloader: null,
      media_in: media,
      save_path: null,
      torrent_in: torrent,
    })
    expect(events.done).toHaveBeenCalledWith(torrent.enclosure)
    expect(mocks.doneNProgress).toHaveBeenCalledOnce()
  })

  it('retries an unrecognized download after confirmation', async () => {
    const submitted: Array<Record<string, unknown>> = []
    server.use(
      http.post(new URL('download/add', API_BASE_URL).href, async ({ request }) => {
        submitted.push((await request.json()) as Record<string, unknown>)
        if (submitted.length === 1) {
          return HttpResponse.json({
            data: { requires_confirmation: true },
            message: '无法识别媒体信息',
            success: false,
          })
        }
        return apiJson({ download_id: 'collection-download' })
      }),
    )
    mocks.confirm.mockResolvedValue(true)
    const user = userEvent.setup()
    const { events, torrent } = await renderDialog()

    await user.click(screen.getByRole('button', { name: '开始下载' }))

    await waitFor(() => expect(events.done).toHaveBeenCalledWith(torrent.enclosure))
    expect(mocks.confirm).toHaveBeenCalledWith({
      type: 'warn',
      title: '无法识别媒体信息',
      content: '无法识别此资源的媒体信息，是否仍要下载？',
      confirmText: '继续下载',
    })
    expect(submitted).toHaveLength(2)
    expect(submitted[0]).not.toHaveProperty('allow_unrecognized')
    expect(submitted[1]).toEqual({
      ...submitted[0],
      allow_unrecognized: true,
    })
    expect(events.error).not.toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(mocks.toastSuccess).toHaveBeenCalledWith('测试站 测试种子 下载成功！')
    expect(mocks.startNProgress).toHaveBeenCalledOnce()
    expect(mocks.doneNProgress).toHaveBeenCalledOnce()
  })

  it('retries with the picked identity when the backend reports same-title versions', async () => {
    const submitted: Array<Record<string, unknown>> = []
    server.use(
      http.post(new URL('download/add', API_BASE_URL).href, async ({ request }) => {
        submitted.push((await request.json()) as Record<string, unknown>)
        if (submitted.length === 1) {
          return HttpResponse.json({
            data: {
              requires_confirmation: true,
              alternatives: [
                { media_source: 'themoviedb', media_id: '243224', title: '凡人修仙传', year: '2025', type: '电视剧' },
                { media_source: 'themoviedb', media_id: '106449', title: '凡人修仙传', year: '2020', type: '电视剧' },
              ],
            },
            message: '《凡人修仙传》有多个同名版本，请选择要下载的版本',
            success: false,
          })
        }
        return apiJson({ download_id: 'picked-version' })
      }),
    )
    const user = userEvent.setup()
    const { events } = await renderDialog({
      torrent: createTorrent({ media_id: undefined, media_source: undefined }),
    })

    await user.click(screen.getByRole('button', { name: '开始下载' }))

    // 版本选择层出现，展示两个同名版本；未识别确认框不应出现。
    await waitFor(() => expect(screen.getByTestId('alternative-version-dialog')).toBeInTheDocument())
    expect(screen.getByTestId('alternative-version-243224')).toHaveTextContent('凡人修仙传 (2025) 电视剧')
    expect(screen.getByTestId('alternative-version-106449')).toHaveTextContent('凡人修仙传 (2020) 电视剧')
    expect(mocks.confirm).not.toHaveBeenCalled()

    // 选动漫版本，复提时带选定身份。
    await user.click(screen.getByTestId('alternative-version-106449'))

    await waitFor(() => expect(events.done).toHaveBeenCalled())
    expect(submitted).toHaveLength(2)
    expect(submitted[0]).not.toHaveProperty('media_source')
    expect(submitted[1]).toMatchObject({ media_source: 'themoviedb', media_id: '106449' })
    expect(submitted[1]).not.toHaveProperty('allow_unrecognized')
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('aborts the download when the version picker is cancelled', async () => {
    const submitted: Array<Record<string, unknown>> = []
    server.use(
      http.post(new URL('download/add', API_BASE_URL).href, async ({ request }) => {
        submitted.push((await request.json()) as Record<string, unknown>)
        return HttpResponse.json({
          data: {
            requires_confirmation: true,
            alternatives: [
              { media_source: 'themoviedb', media_id: '243224', title: '斗破苍穹', year: '2017', type: '电视剧' },
              { media_source: 'themoviedb', media_id: '79481', title: '斗破苍穹', year: '2018', type: '电视剧' },
            ],
          },
          message: '《斗破苍穹》有多个同名版本，请选择要下载的版本',
          success: false,
        })
      }),
    )
    const user = userEvent.setup()
    const { events } = await renderDialog({
      torrent: createTorrent({ media_id: undefined, media_source: undefined }),
    })

    await user.click(screen.getByRole('button', { name: '开始下载' }))

    await waitFor(() => expect(screen.getByTestId('alternative-version-dialog')).toBeInTheDocument())
    await user.click(screen.getByTestId('alternative-version-cancel'))

    await waitFor(() => expect(screen.queryByTestId('alternative-version-dialog')).not.toBeInTheDocument())
    expect(submitted).toHaveLength(1)
    expect(events.done).not.toHaveBeenCalled()
    expect(events.error).not.toHaveBeenCalled()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('keeps the download dialog open when unrecognized download confirmation is cancelled', async () => {
    const submitted = vi.fn()
    server.use(
      downloadHandler(
        'download/add',
        { data: { requires_confirmation: true }, message: '无法识别媒体信息', success: false },
        200,
        submitted,
      ),
    )
    const user = userEvent.setup()
    const { events } = await renderDialog()

    await user.click(screen.getByRole('button', { name: '开始下载' }))

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledOnce())
    expect(submitted).toHaveBeenCalledOnce()
    expect(events.done).not.toHaveBeenCalled()
    expect(events.error).not.toHaveBeenCalled()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(mocks.doneNProgress).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: '开始下载' })).not.toBeDisabled()
  })

  it('treats success:false at HTTP 200 as a business failure', async () => {
    server.use(downloadHandler('download/add', { data: null, message: '下载器拒绝任务', success: false }))
    const user = userEvent.setup()
    const { events } = await renderDialog()

    await user.click(screen.getByRole('button', { name: '开始下载' }))

    await waitFor(() => expect(events.error).toHaveBeenCalledWith('下载器拒绝任务'))
    expect(events.done).not.toHaveBeenCalled()
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith('测试站 测试种子 下载失败：下载器拒绝任务！')
    expect(mocks.startNProgress).toHaveBeenCalledOnce()
    expect(mocks.doneNProgress).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: '开始下载' })).not.toBeDisabled()
  })

  it('preselects netdisk episodes without submitting a download and keeps the suggestion editable', async () => {
    const previewRequest = vi.fn()
    server.use(
      http.post(new URL('netdisk/share/preview', API_BASE_URL).href, async ({ request }) => {
        previewRequest(await request.json())
        return apiJson({
          files: [],
          selected_file_ids: ['episode-1', 'episode-2', 'episode-3'],
          suggested_episode_selection: '1-3',
        })
      }),
    )
    const user = userEvent.setup()
    const { events } = await renderDialog({
      aiAgentEnabled: true,
      media: createMedia({ season: 1 }),
      torrent: createTorrent({
        download_type: 'netdisk',
        enclosure: 'https://pan.example/share/example',
        netdisk_platform: 'quark',
        share_password: '1234',
      }),
    })
    const episodeInput = screen.getByLabelText('指定集数')

    await user.type(episodeInput, '1')
    await user.click(screen.getByTestId('netdisk-ai-preview'))

    await waitFor(() => expect(episodeInput).toHaveValue('1-3'))
    expect(previewRequest).toHaveBeenCalledWith({
      url: 'https://pan.example/share/example',
      password: '1234',
      platform: 'quark',
      season: 1,
      episodes: '1',
    })
    expect(mocks.toastSuccess).toHaveBeenCalledWith('已填入建议集数，请确认后下载')
    expect(events.done).not.toHaveBeenCalled()
    expect(events.error).not.toHaveBeenCalled()
    expect(mocks.doneNProgress).not.toHaveBeenCalled()

    await user.clear(episodeInput)
    await user.type(episodeInput, '2')
    expect(episodeInput).toHaveValue('2')
  })

  it('omits a null season when requesting netdisk episode suggestions', async () => {
    const previewRequest = vi.fn()
    server.use(
      http.post(new URL('netdisk/share/preview', API_BASE_URL).href, async ({ request }) => {
        previewRequest(await request.json())
        return apiJson({
          files: [],
          selected_file_ids: ['episode-1', 'episode-2', 'episode-3'],
          suggested_episode_selection: '1-3',
        })
      }),
    )
    const user = userEvent.setup()
    await renderDialog({
      aiAgentEnabled: true,
      media: createMedia({ season: null }),
      torrent: createTorrent({
        download_type: 'netdisk',
        enclosure: 'https://pan.example/share/example',
        netdisk_platform: 'quark',
        share_password: '1234',
      }),
    })
    const episodeInput = screen.getByLabelText('指定集数')

    await user.type(episodeInput, '1')
    await user.click(screen.getByTestId('netdisk-ai-preview'))

    await waitFor(() => expect(episodeInput).toHaveValue('1-3'))
    expect(previewRequest).toHaveBeenCalledWith({
      url: 'https://pan.example/share/example',
      password: '1234',
      platform: 'quark',
      episodes: '1',
    })
  })

  it('audits a netdisk share and fills only the missing episodes', async () => {
    const submitted = vi.fn()
    const auditRequest = vi.fn()
    server.use(
      http.post(new URL('netdisk/share/audit', API_BASE_URL).href, async ({ request }) => {
        auditRequest(await request.json())
        return apiJson({
          audit: {
            share_title: '示例分享',
            platform: 'quark',
            file_count: 12,
            total_bytes: 1024,
            truncated: false,
            unrecognized_files: 0,
            media: [
              {
                title: '示例剧',
                year: '2026',
                type: '电视剧',
                recognized: true,
                media_source: 'themoviedb',
                media_id: '9001',
                files: 12,
                total_bytes: 1024,
                seasons: [{ season: 1, episodes: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }],
                episodes: [],
                missing_episodes: [9, 10, 11, 12],
                existing_episodes: [1, 2, 3, 4, 5, 6, 7, 8],
                library_evidence: 'media_server',
                library_state: 'present',
                truncated: false,
              },
            ],
          },
        })
      }),
      downloadHandler('download/add', { data: null, message: '', success: true }, 200, submitted),
    )
    const user = userEvent.setup()
    const torrent = createTorrent({
      download_type: 'netdisk',
      enclosure: 'https://pan.example/share/example',
      netdisk_platform: 'quark',
      media_id: undefined,
      media_source: undefined,
    })
    await renderDialog({ torrent })
    const episodeInput = screen.getByLabelText('指定集数')

    await user.click(screen.getByTestId('netdisk-share-audit'))

    await waitFor(() =>
      expect(screen.getByTestId('netdisk-share-audit-summary')).toHaveTextContent('缺 E09-E12'),
    )
    expect(auditRequest).toHaveBeenCalledWith({
      url: 'https://pan.example/share/example',
      password: '',
      platform: 'quark',
    })

    await user.click(screen.getByTestId('netdisk-share-audit-fill'))
    expect(episodeInput).toHaveValue('E09-E12')

    await user.click(screen.getByRole('button', { name: '开始下载' }))
    await waitFor(() => expect(submitted).toHaveBeenCalledOnce())
    expect(submitted.mock.calls[0][0]).toMatchObject({ episode_selection: 'E09-E12' })
  })

  it('keeps the audit summary read-only when the library has no evidence', async () => {
    server.use(
      http.post(new URL('netdisk/share/audit', API_BASE_URL).href, () =>
        apiJson({
          audit: {
            share_title: '示例分享',
            platform: 'quark',
            file_count: 12,
            total_bytes: 1024,
            truncated: false,
            unrecognized_files: 0,
            media: [
              {
                title: '示例剧',
                year: '2026',
                type: '电视剧',
                recognized: true,
                media_source: 'themoviedb',
                media_id: '9001',
                files: 12,
                total_bytes: 1024,
                seasons: [{ season: 1, episodes: [1, 2, 3] }],
                episodes: [],
                missing_episodes: [],
                existing_episodes: [],
                library_evidence: 'none',
                library_state: 'unknown',
                truncated: false,
              },
            ],
          },
        }),
      ),
    )
    const user = userEvent.setup()
    await renderDialog({
      torrent: createTorrent({
        download_type: 'netdisk',
        enclosure: 'https://pan.example/share/example',
        netdisk_platform: 'quark',
      }),
    })

    await user.click(screen.getByTestId('netdisk-share-audit'))

    await waitFor(() =>
      expect(screen.getByTestId('netdisk-share-audit-summary')).toHaveTextContent('媒体库证据不足'),
    )
    expect(screen.queryByTestId('netdisk-share-audit-fill')).not.toBeInTheDocument()
  })

  it('hides AI preselection when the agent is disabled but keeps manual episode entry', async () => {
    const user = userEvent.setup()
    await renderDialog({
      aiAgentEnabled: false,
      torrent: createTorrent({
        download_type: 'netdisk',
        enclosure: 'https://pan.example/share/example',
        netdisk_platform: 'quark',
      }),
    })
    const episodeInput = screen.getByLabelText('指定集数')

    expect(screen.queryByTestId('netdisk-ai-preview')).not.toBeInTheDocument()
    await user.type(episodeInput, '1-3')
    expect(episodeInput).toHaveValue('1-3')
  })

  it('clears loading and progress after an HTTP failure without emitting done', async () => {
    server.use(downloadHandler('download/add', { message: '服务异常', success: false }, 500))
    const user = userEvent.setup()
    const { events } = await renderDialog()

    await user.click(screen.getByRole('button', { name: '开始下载' }))

    await waitFor(() => expect(mocks.doneNProgress).toHaveBeenCalledOnce())
    expect(mocks.startNProgress).toHaveBeenCalledOnce()
    expect(events.done).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '开始下载' })).not.toBeDisabled()
  })

  it('auto-audits on open and prefills the current season missing episodes', async () => {
    const auditRequest = vi.fn()
    server.use(
      http.post(new URL('netdisk/share/audit', API_BASE_URL).href, async ({ request }) => {
        auditRequest(await request.json())
        return apiJson({
          audit: {
            share_title: '示例分享',
            platform: 'quark',
            file_count: 8,
            total_bytes: 1024,
            truncated: false,
            unrecognized_files: 0,
            media: [
              {
                title: '示例剧',
                year: '2026',
                type: '电视剧',
                recognized: true,
                media_source: 'themoviedb',
                media_id: '6001',
                files: 8,
                total_bytes: 1024,
                seasons: [
                  { season: 1, episodes: [1, 2, 3, 4] },
                  { season: 2, episodes: [1, 2, 3, 4] },
                ],
                episodes: [],
                missing_episodes: [3, 4],
                existing_episodes: [1, 2],
                season_gaps: [
                  { season: 1, missing_episodes: [1, 2], existing_episodes: [] },
                  { season: 2, missing_episodes: [3, 4], existing_episodes: [1, 2] },
                ],
                library_evidence: 'media_server',
                library_state: 'present',
                truncated: false,
              },
            ],
          },
        })
      }),
    )
    await renderDialog({
      media: createMedia({ type: '电视剧', title: '示例剧', year: 2026, season: 2 }),
      torrent: createTorrent({
        download_type: 'netdisk',
        enclosure: 'https://pan.example/share/example',
        netdisk_platform: 'quark',
        media_id: undefined,
        media_source: undefined,
      }),
    })

    await waitFor(() => expect(screen.getByLabelText('指定集数')).toHaveValue('E03-E04'))
    expect(auditRequest).toHaveBeenCalledWith({
      url: 'https://pan.example/share/example',
      password: '',
      platform: 'quark',
      media_source: 'themoviedb',
      media_id: '6001',
      mtype: '电视剧',
      title: '示例剧',
      year: '2026',
      season: 2,
    })
  })

  it('skips the automatic audit when the dialog has no media identity', async () => {
    const auditRequest = vi.fn()
    server.use(
      http.post(new URL('netdisk/share/audit', API_BASE_URL).href, () => {
        auditRequest()
        return apiJson({ audit: null })
      }),
    )
    await renderDialog({
      torrent: createTorrent({
        download_type: 'netdisk',
        enclosure: 'https://pan.example/share/example',
        netdisk_platform: 'quark',
        media_id: undefined,
        media_source: undefined,
      }),
    })

    await new Promise(resolve => setTimeout(resolve, 50))
    expect(auditRequest).not.toHaveBeenCalled()
    expect(screen.getByLabelText('指定集数')).toHaveValue('')
  })

  it('keeps manually typed episodes when the audit fails', async () => {
    const auditCalls = vi.fn()
    server.use(
      http.post(new URL('netdisk/share/audit', API_BASE_URL).href, () => {
        auditCalls()
        return HttpResponse.json({ detail: 'boom' }, { status: 500 })
      }),
    )
    const user = userEvent.setup()
    await renderDialog({
      media: createMedia({ type: '电视剧', title: '示例剧', year: 2026, season: 1 }),
      torrent: createTorrent({
        download_type: 'netdisk',
        enclosure: 'https://pan.example/share/example',
        netdisk_platform: 'quark',
        media_id: undefined,
        media_source: undefined,
      }),
    })
    const episodeInput = screen.getByLabelText('指定集数')

    await waitFor(() => expect(auditCalls).toHaveBeenCalledTimes(1))
    await user.type(episodeInput, '5')
    await user.click(screen.getByTestId('netdisk-share-audit'))

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled())
    expect(episodeInput).toHaveValue('5')
  })
})
