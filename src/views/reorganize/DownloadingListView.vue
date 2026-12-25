<script lang="ts" setup>
import api from '@/api'
import type { DownloadingInfo } from '@/api/types'
import NoDataFound from '@/components/states/NoDataFound.vue'
import DownloadingCard from '@/components/cards/DownloadingCard.vue'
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

interface NetdiskRateLimitData {
  rate_limit_kb: number
  effective_limit_kb: number
  scheduled: boolean
}

const canManageNetdiskRateLimit = computed(() => props.type === 'netdisk' && userStore.superUser)
const rateLimitState = ref<NetdiskRateLimitData | null>(null)
const rateLimitInput = ref('')
const rateLimitLoading = ref(false)
const rateLimitSaving = ref(false)

/** 把 KB/s 配置换算成输入框展示的 MB/s，最多保留三位小数。 */
function formatRateLimitMb(kilobytes: number) {
  return String(Number((kilobytes / 1024).toFixed(3)))
}

const effectiveRateLimitMb = computed(() => formatRateLimitMb(rateLimitState.value?.effective_limit_kb ?? 0))

/** 只在收到服务端响应后更新输入与生效提示，避免把用户输入误当成已保存值。 */
function applyRateLimitState(state: NetdiskRateLimitData) {
  rateLimitState.value = state
  rateLimitInput.value = formatRateLimitMb(state.rate_limit_kb)
}

/** 读取与设置页同一份网盘下载器 rate_limit，以及当前时段的生效值。 */
async function loadNetdiskRateLimit() {
  if (!canManageNetdiskRateLimit.value || rateLimitLoading.value) return
  rateLimitLoading.value = true
  try {
    const state = await api.get<NetdiskRateLimitData>('download/netdisk/rate-limit', { feedback: 'silent' })
    applyRateLimitState(state)
  } catch (error) {
    console.error(error)
    $toast.error(t('downloading.rateLimitLoadFailed'))
  } finally {
    rateLimitLoading.value = false
  }
}

/** 保存全局限速；请求在途时禁用按钮并丢弃重复点击。 */
async function saveNetdiskRateLimit() {
  if (!canManageNetdiskRateLimit.value || rateLimitSaving.value) return
  const raw = String(rateLimitInput.value ?? '').trim()
  const megabytes = Number(raw)
  if (!raw || !Number.isFinite(megabytes) || megabytes < 0) {
    $toast.error(t('downloading.rateLimitInvalid'))
    return
  }

  rateLimitSaving.value = true
  try {
    const state = await api.put<NetdiskRateLimitData>(
      'download/netdisk/rate-limit',
      { rate_limit_kb: Math.round(megabytes * 1024) },
      { feedback: 'silent' },
    )
    applyRateLimitState(state)
    $toast.success(t('downloading.rateLimitSaved'))
  } catch (error) {
    console.error(error)
    $toast.error(t('downloading.rateLimitSaveFailed'))
  } finally {
    rateLimitSaving.value = false
  }
}

// 只有当前活动页签才读取；切回页签时重新获取服务端值，不把旧响应当保存成功。
watch(
  [canManageNetdiskRateLimit, () => props.active],
  ([allowed, active]) => {
    if (allowed && active !== false) void loadNetdiskRateLimit()
  },
  { immediate: true },
)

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
  <LoadingBanner v-if="!isRefreshed" class="mt-12" />
  <div v-else class="downloading-toolbar">
    <span class="text-caption text-medium-emphasis">
      {{ t('downloading.bulkHint') }}
    </span>
    <div class="downloading-toolbar__actions">
      <div
        v-if="canManageNetdiskRateLimit && rateLimitState"
        class="netdisk-rate-limit"
        data-testid="netdisk-rate-limit"
      >
        <div class="netdisk-rate-limit__row">
          <VTextField
            v-model="rateLimitInput"
            class="netdisk-rate-limit__input"
            type="number"
            min="0"
            step="0.1"
            density="compact"
            variant="outlined"
            hide-details
            :label="t('downloader.netdiskRateLimit')"
            :aria-label="t('downloader.netdiskRateLimit')"
            :disabled="rateLimitSaving || rateLimitLoading"
          />
          <VBtn
            data-testid="netdisk-rate-limit-save"
            size="small"
            color="primary"
            variant="tonal"
            :loading="rateLimitSaving"
            :disabled="rateLimitSaving || rateLimitLoading"
            @click="saveNetdiskRateLimit"
          >
            {{ t('downloading.rateLimitApply') }}
          </VBtn>
        </div>
        <span class="text-caption text-medium-emphasis">{{ t('downloader.netdiskRateLimitHint') }}</span>
        <span
          v-if="rateLimitState.scheduled"
          data-testid="netdisk-rate-limit-scheduled"
          class="text-caption text-warning"
        >
          {{ t('downloading.rateLimitScheduledHint', { limit: effectiveRateLimitMb }) }}
        </span>
      </div>
      <div class="d-flex ga-2">
        <VBtn
          data-testid="pause-all"
          size="small"
          color="info"
          variant="tonal"
          prepend-icon="mdi-pause"
          :disabled="downloadingTasks.length === 0 || bulkAction !== null"
          :loading="bulkAction === 'stop'"
          @click="runBulkAction('stop')"
        >
          {{ t('downloading.pauseAll') }}
        </VBtn>
        <VBtn
          data-testid="resume-all"
          size="small"
          color="primary"
          variant="tonal"
          prepend-icon="mdi-play"
          :disabled="pausedTasks.length === 0 || bulkAction !== null"
          :loading="bulkAction === 'start'"
          @click="runBulkAction('start')"
        >
          {{ t('downloading.resumeAll') }}
        </VBtn>
      </div>
    </div>
  </div>
  <ProgressiveCardGrid
    v-if="filteredDataList.length > 0"
    :items="filteredDataList"
    :get-item-key="item => item.hash || item.name"
    :min-item-width="320"
    :estimated-item-height="152"
  >
    <template #default="{ item }">
      <DownloadingCard :info="item" :downloader-name="props.name" :downloader-type="props.type" @updated="fetchData" />
    </template>
  </ProgressiveCardGrid>
  <NoDataFound
    v-if="filteredDataList.length === 0 && isRefreshed"
    error-code="404"
    :error-title="t('downloading.noTask')"
    :error-description="t('downloading.noTaskDescription')"
  />
</template>

<style lang="scss" scoped>
.downloading-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-block-end: 12px;
  padding-inline: 2px;
}

.downloading-toolbar__actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 12px;
}

.netdisk-rate-limit {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 230px;
}

.netdisk-rate-limit__row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.netdisk-rate-limit__input {
  flex: 1 1 130px;
  min-width: 120px;
  max-width: 180px;
}

@media (max-width: 600px) {
  .downloading-toolbar {
    align-items: stretch;
    flex-direction: column;
  }

  .downloading-toolbar__actions {
    justify-content: flex-start;
  }

  .netdisk-rate-limit {
    width: 100%;
  }

  .netdisk-rate-limit__input {
    max-width: none;
  }
}
</style>
