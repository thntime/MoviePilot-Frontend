import type { Context } from '@/api/types'
import CustomResourceDialog from '@/components/dialog/CustomResourceDialog.vue'
import { fireEvent, screen, waitFor } from '@testing-library/vue'
import { apiJson } from '@tests/support/msw/response'
import { server } from '@tests/support/msw/server'
import { renderWithProviders } from '@tests/support/render'
import { HttpResponse, http } from 'msw'
import { defineComponent, h } from 'vue'
import { describe, expect, it, vi } from 'vitest'

const API_BASE_URL = 'http://localhost/api/v1/'

const DialogStub = defineComponent({
  name: 'VDialog',
  props: { modelValue: { type: Boolean, default: true } },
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

const TextFieldStub = defineComponent({
  name: 'NativeTextFieldStub',
  props: {
    label: String,
    modelValue: { type: String, default: '' },
  },
  emits: ['update:modelValue'],
  setup(props, { emit }) {
    return () =>
      h('label', [
        props.label,
        h('input', {
          'aria-label': props.label,
          'value': props.modelValue ?? '',
          'onInput': (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value),
        }),
      ])
  },
})

const SHARE_URL = 'https://pan.quark.cn/s/8de221138d08'

function createContext(): Context {
  return {
    meta_info: { name: '无耻之徒', season_episode: 'S01E01-E03', title: '无耻之徒 S01E01-E03' },
    media_info: null,
    torrent_info: {
      description: null,
      download_type: 'netdisk',
      downloadvolumefactor: 0,
      enclosure: SHARE_URL,
      labels: ['custom'],
      netdisk_platform: 'quark',
      site_name: '自定义资源',
      size: 3072,
      title: '无耻之徒 S01E01-E03',
      uploadvolumefactor: 1,
    },
  } as unknown as Context
}

async function renderDialog(onAdded = vi.fn()) {
  return renderWithProviders(CustomResourceDialog, {
    global: {
      stubs: {
        VDialog: DialogStub,
        VDialogCloseBtn: DialogCloseButtonStub,
        VTextField: TextFieldStub,
      },
    },
    props: { modelValue: true },
    attrs: { onAdded },
  })
}

describe('CustomResourceDialog', () => {
  it('parses the share link and adds the confirmed resource', async () => {
    const context = createContext()
    const onAdded = vi.fn()
    server.use(
      http.post(new URL('search/custom', API_BASE_URL).href, () => apiJson(context)),
    )
    await renderDialog(onAdded)

    await fireEvent.update(screen.getByLabelText('分享链接'), SHARE_URL)
    await fireEvent.click(screen.getByRole('button', { name: '解析' }))

    expect(await screen.findByText('无耻之徒 S01E01-E03')).toBeInTheDocument()
    expect(screen.getByText(/quark/)).toBeInTheDocument()

    await fireEvent.click(screen.getByRole('button', { name: '添加' }))

    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(context))
  })

  it('shows the backend reason when the share cannot be parsed', async () => {
    server.use(
      http.post(
        new URL('search/custom', API_BASE_URL).href,
        () => HttpResponse.json({ detail: '不是有效的网盘分享链接' }, { status: 400 }),
      ),
    )
    await renderDialog()

    await fireEvent.update(screen.getByLabelText('分享链接'), 'https://example.com/abc')
    await fireEvent.click(screen.getByRole('button', { name: '解析' }))

    expect(await screen.findByText('不是有效的网盘分享链接')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '添加' })).not.toBeInTheDocument()
  })

  it('requires a share link before parsing', async () => {
    await renderDialog()

    await fireEvent.click(screen.getByRole('button', { name: '解析' }))

    expect(await screen.findByText('请填写网盘分享链接')).toBeInTheDocument()
  })
})
