import type { DownloaderConf } from '@/api/types'
import DownloaderInfoDialog from '@/components/dialog/DownloaderInfoDialog.vue'
import DialogCloseBtn from '@/@core/components/DialogCloseBtn.vue'
import { fireEvent, screen, waitFor, within } from '@testing-library/vue'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '@tests/support/render'
import { flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiGet: vi.fn(), storages: vi.fn() }))

vi.mock('@/api', () => ({
  default: { get: (...args: unknown[]) => mocks.apiGet(...args) },
}))

vi.mock('@/api/storage', () => ({ listStorageOptions: mocks.storages }))

vi.mock('@/composables/useStorageOptions', () => ({
  useStorageOptions: () => ({
    catalog: ref([
      { type: 'local', name: '本地' },
      { type: 'smb', name: 'SMB' },
      { type: 'legacy-cloud', name: '旧插件存储' },
    ]),
    loadStorageCatalog: () => Promise.resolve(),
  }),
}))

vi.mock('vue-toastification', () => ({
  useToast: () => ({ error: vi.fn(), info: vi.fn() }),
}))

const netdiskDownloader: DownloaderConf = {
  name: 'Netdisk',
  type: 'netdisk',
  default: false,
  enabled: true,
  config: {},
  path_mapping: [],
}

/** 渲染网盘下载器配置弹窗并返回保存回调。 */
async function renderDialog(config: DownloaderConf['config'] = {}) {
  const downloader = { ...netdiskDownloader, config: { ...config } }
  const onChange = vi.fn()

  await renderWithProviders(DownloaderInfoDialog, {
    props: {
      modelValue: true,
      downloader,
      downloaders: [downloader],
      onChange,
    },
    global: { stubs: { VDialogCloseBtn: true } },
  })

  return { onChange }
}

/** 保留真实表单和存储控件，观察保存后的完整路径映射。 */
async function renderDownloader(storagePath: string, downloadPath = '/downloads/') {
  const requestCount = mocks.storages.mock.calls.length + 1
  const downloader: DownloaderConf = {
    name: 'qb-test',
    type: 'qbittorrent',
    default: false,
    enabled: true,
    config: { host: 'http://downloader.invalid' },
    path_mapping: [[storagePath, downloadPath]],
  }
  const view = await renderWithProviders(DownloaderInfoDialog, {
    props: { downloader, downloaders: [downloader] },
    global: { components: { VDialogCloseBtn: DialogCloseBtn } },
  })
  await waitFor(() => expect(mocks.storages).toHaveBeenCalledTimes(requestCount))
  await flushPromises()
  return { ...view, downloader }
}

beforeEach(() => {
  mocks.storages.mockReset().mockResolvedValue([
    { id: 'storage-first', type: 'smb', name: '工作' },
    { id: 'storage-second', type: 'smb', name: '家庭' },
  ])
})

describe('DownloaderInfoDialog 网盘转存优先', () => {
  beforeEach(() => {
    mocks.apiGet.mockReset().mockResolvedValue([])
  })

  it('未配置时转存优先默认为关闭', async () => {
    await renderDialog()

    expect(await screen.findByLabelText('转存优先')).not.toBeChecked()
  })

  it('开启转存优先后保存回写 config.transfer_first', async () => {
    const { onChange } = await renderDialog()
    const transferFirstSwitch = await screen.findByLabelText('转存优先')

    await fireEvent.click(transferFirstSwitch)
    expect(transferFirstSwitch).toBeChecked()

    await fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({
          config: expect.objectContaining({ transfer_first: true }),
        }),
        'Netdisk',
      ),
    )
  })
})

describe('DownloaderInfoDialog 存储实例映射', () => {
  it.each(['F:\\downloads\\qb', 'F:/downloads/qb'])('保存 Windows 下载器路径 %s', async downloadPath => {
    const view = await renderDownloader('/incoming/', downloadPath)
    await fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(view.emitted().change).toHaveLength(1))
    expect(view.emitted().change).toEqual([
      [expect.objectContaining({ path_mapping: [['/incoming/', downloadPath]] }), 'qb-test'],
    ])
  })

  it('本地存储路径支持 Windows 绝对路径', async () => {
    const view = await renderDownloader('C:\\Movies\\')
    await fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(view.emitted().change).toHaveLength(1))
    expect(view.emitted().change).toEqual([
      [expect.objectContaining({ path_mapping: [['C:\\Movies\\', '/downloads/']] }), 'qb-test'],
    ])
  })

  it.each(['relative/path', 'F:downloads'])('拒绝下载器相对路径 %s', async downloadPath => {
    const view = await renderDownloader('/incoming/', downloadPath)
    await fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByText('请输入绝对路径，如 /downloads 或 F:\\downloads')).toBeInTheDocument()
    expect(view.emitted().change).toBeUndefined()
  })

  it('远端存储路径仍要求 POSIX 绝对路径', async () => {
    const view = await renderDownloader('smb:F:\\downloads')
    await fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByText('必须以 / 开头')).toBeInTheDocument()
    expect(view.emitted().change).toBeUndefined()
  })

  it('按实例展示同类型账号，明确切换前缀时保持路径并保存精确 ID', async () => {
    const user = userEvent.setup()
    const view = await renderDownloader('smb:/same/')
    const path = screen.getByDisplayValue('/same/')
    const card = path.closest('.path-mapping-card') as HTMLElement
    expect(card).toHaveTextContent('工作')
    await user.click(within(card).getByRole('combobox'))
    expect(await screen.findByRole('option', { name: '工作' })).toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: '家庭' }))
    await user.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(view.emitted().change).toHaveLength(1))
    expect(view.emitted().change).toEqual([
      [expect.objectContaining({ path_mapping: [['storage-second:/same/', '/downloads/']] }), 'qb-test'],
    ])
    expect(view.downloader.path_mapping).toEqual([['smb:/same/', '/downloads/']])
  })

  it.each(['smb', 'storage-second', 'unknown-provider.account'])('只编辑后缀时完整保留 %s 前缀', async prefix => {
    const user = userEvent.setup()
    const view = await renderDownloader(`${prefix}:/same/`)
    await fireEvent.update(screen.getByDisplayValue('/same/'), '/changed/')
    await user.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(view.emitted().change).toHaveLength(1))
    expect(view.emitted().change).toEqual([
      [expect.objectContaining({ path_mapping: [[`${prefix}:/changed/`, '/downloads/']] }), 'qb-test'],
    ])
    expect(view.downloader.path_mapping).toEqual([[`${prefix}:/same/`, '/downloads/']])
  })

  it.each(['C:\\Movies\\', 'D:relative', '/local/'])('Windows 和本地路径 %s 不会拆成存储前缀', async path => {
    const view = await renderDownloader(path)
    expect(screen.getByDisplayValue(path)).toBeInTheDocument()
    view.unmount()
  })

  it('实例选项失败时仍能编辑已有未知前缀，卸载后忽略迟到回执', async () => {
    mocks.storages.mockRejectedValueOnce(new Error('offline'))
    const view = await renderDownloader('unknown-account:/same/')
    await fireEvent.update(screen.getByDisplayValue('/same/'), '/changed/')
    await fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(view.emitted().change).toHaveLength(1))
    expect(view.emitted().change).toEqual([
      [expect.objectContaining({ path_mapping: [['unknown-account:/changed/', '/downloads/']] }), 'qb-test'],
    ])
    let finish!: (value: unknown[]) => void
    mocks.storages.mockReturnValueOnce(
      new Promise(resolve => {
        finish = resolve
      }),
    )
    const late = await renderDownloader('smb:/same/')
    late.unmount()
    finish([{ id: 'storage-late', type: 'smb', name: '迟到' }])
    await flushPromises()
    expect(screen.queryByText('迟到')).not.toBeInTheDocument()
  })
})

describe('DownloaderInfoDialog 平台覆盖按启用平台渲染', () => {
  it('只启用夸克时只渲染一行平台覆盖', async () => {
    mocks.apiGet
      .mockReset()
      .mockImplementation((url: string) =>
        url === 'system/setting/NetdiskEnabledPlatforms' ? Promise.resolve({ value: ['quark'] }) : Promise.resolve([]),
      )

    await renderDialog()
    await flushPromises()

    expect(await screen.findByText('夸克')).toBeInTheDocument()
    expect(screen.queryByText('UC')).not.toBeInTheDocument()
    expect(screen.queryByText('123云盘')).not.toBeInTheDocument()
    expect(screen.queryByText('迅雷')).not.toBeInTheDocument()
  })

  it('限速输入框按 MB/s 展示，保存时换算回 KB/s', async () => {
    mocks.apiGet.mockResolvedValue([])
    const { onChange } = await renderDialog({ rate_limit: 5120 })

    const rateLimit = await screen.findByLabelText('全局限速')
    expect(rateLimit).toHaveValue(5)

    await fireEvent.update(rateLimit, '2.5')
    await fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({
          config: expect.objectContaining({ rate_limit: 2560 }),
        }),
        'Netdisk',
      ),
    )
  })

  it('按时段限速可新增并随配置保存', async () => {
    mocks.apiGet.mockResolvedValue([])
    const { onChange } = await renderDialog({
      rate_limit: 0,
      speed_schedule: [{ start: '22:00', end: '02:00', limit: 5 }],
    })

    expect(await screen.findByText('按时段限速')).toBeInTheDocument()
    expect(screen.getByDisplayValue('22:00')).toBeInTheDocument()
    expect(screen.getByDisplayValue('02:00')).toBeInTheDocument()

    await fireEvent.click(screen.getByRole('button', { name: '添加时段' }))
    await fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({
          config: expect.objectContaining({
            speed_schedule: [
              { start: '22:00', end: '02:00', limit: 5 },
              { start: '22:00', end: '02:00', limit: 5 },
            ],
          }),
        }),
        'Netdisk',
      ),
    )
  })
})
