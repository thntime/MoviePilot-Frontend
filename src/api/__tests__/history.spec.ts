import { clearLegacyTransferHistory, deleteContentVerify } from '@/api/history'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiDelete: vi.fn(),
  apiPost: vi.fn(),
}))

vi.mock('@/api', () => ({
  default: {
    delete: (...args: unknown[]) => mocks.apiDelete(...args),
    post: (...args: unknown[]) => mocks.apiPost(...args),
  },
}))

describe('history api', () => {
  beforeEach(() => {
    mocks.apiDelete.mockReset()
    mocks.apiPost.mockReset()
    mocks.apiDelete.mockResolvedValue(null)
  })

  it('clears legacy transfer history through the destructive DELETE endpoint', async () => {
    await clearLegacyTransferHistory()

    expect(mocks.apiDelete).toHaveBeenCalledOnce()
    expect(mocks.apiDelete).toHaveBeenCalledWith('history/transfer/all', { feedback: 'silent' })
  })

  it('unwraps the delete response envelope to the record payload', async () => {
    mocks.apiPost.mockResolvedValue({
      success: true,
      message: '已删除记录',
      data: { record: 'deleted', source: { status: 'not_requested', message: '' } },
    })

    const result = await deleteContentVerify('12', false)

    expect(mocks.apiPost).toHaveBeenCalledWith(
      'history/verify/delete?deletesrc=false',
      { id: '12' },
      { feedback: 'silent' },
    )
    expect(result.record).toBe('deleted')
  })

  it('passes an already unwrapped record payload straight through', async () => {
    mocks.apiPost.mockResolvedValue({
      record: 'retained',
      source: { status: 'failed', message: '路径不在下载目录内，已拒绝删除' },
    })

    const result = await deleteContentVerify('12', true)

    expect(mocks.apiPost).toHaveBeenCalledWith(
      'history/verify/delete?deletesrc=true',
      { id: '12' },
      { feedback: 'silent' },
    )
    expect(result.record).toBe('retained')
    expect(result.source.status).toBe('failed')
  })
})
