import api from '@/api'
import type { ContentVerifyPage, ContentVerifyDeleteResult } from '@/api/types'

/** 清空全部旧整理记录；后端会保留持久失败任务，且不会删除任何文件。 */
export async function clearLegacyTransferHistory(): Promise<void> {
  await api.delete<null>('history/transfer/all', { feedback: 'silent' })
}

// 查询下载内容校验记录，status 为空或 all 时返回全部状态
export async function contentVerifyList(
  params: { page?: number; count?: number; status?: string; tier?: string } = {},
) {
  return await api.get<ContentVerifyPage>('history/verify', { params })
}

// 人工放行一条内容校验记录
export async function acceptContentVerify(id: string) {
  return await api.post<{ success: boolean; message: string }>('history/verify/accept', { id })
}

// 删除一条内容校验记录；deleteSrc 为真时连下载目录里的本地副本一起删
export async function deleteContentVerify(id: string, deleteSrc = false) {
  return await api.post<ContentVerifyDeleteResult>(
    `history/verify/delete?deletesrc=${deleteSrc ? 'true' : 'false'}`,
    { id },
    { feedback: 'silent' },
  )
}
