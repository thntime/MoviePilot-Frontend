<script lang="ts" setup>
import api from '@/api'
import type { DownloadingInfo } from '@/api/types'
import NoDataFound from '@/components/states/NoDataFound.vue'
import DownloadingCard from '@/components/cards/DownloadingCard.vue'
import DownloadControlDeck from '@/components/download/DownloadControlDeck.vue'
import DownloadRateLimitControl from '@/components/download/DownloadRateLimitControl.vue'
import ProgressiveCardGrid from '@/components/misc/ProgressiveCardGrid.vue'
import { useUserStore } from '@/stores'
import { useI18n } from 'vue-i18n'
import { useBackground } from '@/composables/useBackground'
import { useKeepAliveRefresh } from '@/composables/useKeepAliveRefresh'
import { useToast } from 'vue-toastification'

// 国际化
const { t } = useI18n()
const { useConditionalDataRefresh } = useBackground()
const $toast = useToast()

// 定义输入参数
const props = defineProps<{
  name: string
  type?: string
  active?: boolean
}>()

// 用户 Store
const userStore = useUserStore()

// 数据列表
const dataList = ref<DownloadingInfo[]>([])

// 是否刷新过
const isRefreshed = ref(false)

// 获取当前下载器的任务快照
async function fetchData() {
  try {
    dataList.value = await api.get('download/', { params: { name: props.name } })
    isRefreshed.value = true
  } catch (error) {
    console.error(error)
  }
}

// 管理员显示全部下载任务，普通用户仅显示本人任务
const filteredDataList = computed(() => {
  // 从 Store 中获取用户信息
  const superUser = userStore.superUser
  const userName = userStore.userName
  if (superUser) return dataList.value
  else return dataList.value.filter(data => data.userid === userName || data.username === userName)
})

// 批量操作只处理当前页签里当前用户看得见、且状态匹配的任务。
const downloadingTasks = computed(() =>
  filteredDataList.value.filter(data => data.hash && data.state === 'downloading'),
)
const pausedTasks = computed(() => filteredDataList.value.filter(data => data.hash && data.state === 'paused'))
const bulkAction = ref<'start' | 'stop' | null>(null)

const canManageNetdiskRateLimit = computed(() => props.type === 'netdisk' && userStore.superUser)

/** 逐个暂停或继续当前列表中的任务，并按接口真实返回统计成败。 */
async function runBulkAction(operation: 'start' | 'stop') {
  if (bulkAction.value) return
  const tasks = operation === 'stop' ? downloadingTasks.value : pausedTasks.value
  if (tasks.length === 0) return

  bulkAction.value = operation
  let success = 0
  let failed = 0
  try {
    for (const task of tasks) {
      try {
        // 普通 API 客户端已在 success=false 时 reject，能走到这里就是单任务成功。
        await api.get<null>(`download/${operation}/${task.hash}`, {
          params: { name: props.name },
          feedback: 'silent',
        })
        success += 1
      } catch (error) {
        console.error(error)
        failed += 1
      }
    }
    if (failed > 0) $toast.error(t('downloading.bulkPartial', { success, failed }))
    else $toast.success(t('downloading.bulkSuccess', { count: success }))
  } finally {
    await fetchData()
    bulkAction.value = null
  }
}

// 每个下载器独立持有刷新身份，非活动标签不占用轮询资源。
useConditionalDataRefresh(
  `downloading-list-${props.name}`,
  fetchData,
  computed(() => props.active !== false),
  3000, // 3秒间隔
  false, // 初始加载交给 keep-alive 页面自身，避免同时发起两次请求
)

onMounted(fetchData)

useKeepAliveRefresh(fetchData, {
  active: computed(() => props.active !== false),
})
</script>

<template>
  <div class="downloading-workspace">
    <LoadingBanner v-if="!isRefreshed" class="mt-12" />
    <template v-else>
      <DownloadControlDeck :active-count="downloadingTasks.length" :paused-count="pausedTasks.length">
        <template v-if="canManageNetdiskRateLimit" #rate-limit>
          <DownloadRateLimitControl :active="props.active !== false" />
        </template>
        <template #actions>
          <VBtnGroup
            class="downloading-bulk-actions"
            role="group"
            :aria-label="t('downloading.bulkActions')"
            variant="outlined"
            divided
          >
            <VBtn
              data-testid="pause-all"
              height="40"
              color="info"
              variant="outlined"
              prepend-icon="mdi-pause"
              :disabled="downloadingTasks.length === 0 || bulkAction !== null"
              :loading="bulkAction === 'stop'"
              @click="runBulkAction('stop')"
            >
              {{ t('downloading.pauseAll') }}
            </VBtn>
            <VBtn
              data-testid="resume-all"
              height="40"
              color="primary"
              variant="outlined"
              prepend-icon="mdi-play"
              :disabled="pausedTasks.length === 0 || bulkAction !== null"
              :loading="bulkAction === 'start'"
              @click="runBulkAction('start')"
            >
              {{ t('downloading.resumeAll') }}
            </VBtn>
          </VBtnGroup>
        </template>
      </DownloadControlDeck>
      <ProgressiveCardGrid
        v-if="filteredDataList.length > 0"
        :items="filteredDataList"
        :get-item-key="item => item.hash || item.name"
        :min-item-width="360"
        :estimated-item-height="168"
      >
        <template #default="{ item }">
          <DownloadingCard
            :info="item"
            :downloader-name="props.name"
            :downloader-type="props.type"
            @updated="fetchData"
          />
        </template>
      </ProgressiveCardGrid>
      <NoDataFound
        v-if="filteredDataList.length === 0"
        error-code="404"
        :error-title="t('downloading.noTask')"
        :error-description="t('downloading.noTaskDescription')"
      />
    </template>
  </div>
</template>

<style lang="scss" scoped>
.downloading-workspace {
  display: flex;
  flex-direction: column;
  container-type: inline-size;
}

.downloading-bulk-actions {
  flex: 0 0 auto;
}

@media (max-width: 700px) {
  .downloading-bulk-actions {
    inline-size: 100%;
  }

  .downloading-bulk-actions .v-btn {
    flex: 1 1 0;
    min-inline-size: 0;
  }
}
</style>
