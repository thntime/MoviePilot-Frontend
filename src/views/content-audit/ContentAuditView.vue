<script lang="ts" setup>
import type { ContentVerifyItem } from '@/api/types'
import { acceptContentVerify, contentVerifyList, deleteContentVerify } from '@/api/history'
import AppFilterBar from '@/components/filter/AppFilterBar.vue'
import NoDataFound from '@/components/states/NoDataFound.vue'
import TransferHistoryDeleteDialog from '@/components/dialog/TransferHistoryDeleteDialog.vue'
import { useToast } from 'vue-toastification'
import { useI18n } from 'vue-i18n'

// 国际化
const { t } = useI18n()
// 结果提示
const $toast = useToast()

// 内容审核只开放两档删除：仅删记录、连下载文件一起删
const DELETE_MODES: ('record' | 'source')[] = ['record', 'source']

// 每页条数可选项
const PAGE_SIZES = [25, 50, 100]

// 当前页记录
const items = ref<ContentVerifyItem[]>([])
// 当前筛选条件下的记录总数
const total = ref(0)
// 待处理占用（字节）
const pendingSize = ref(0)
// 各状态记录数
const counts = ref<Record<string, number>>({})
// 各档位记录数
const tierCounts = ref<Record<string, number>>({})
// 证据得分满分，由接口给出
const scoreTotal = ref(0)
// 状态筛选，all 表示全部
const status = ref('all')
// 档位筛选，all 表示全部
const tier = ref('all')
// 当前页码
const page = ref(1)
// 每页条数
const pageSize = ref(PAGE_SIZES[0])
// 正在处理的记录标识
const busyId = ref('')
// 是否已加载过
const loaded = ref(false)
// 已选记录标识
const selectedIds = ref<string[]>([])
// 删除确认弹窗是否打开
const deleteDialogVisible = ref(false)
// 删除确认弹窗标题
const deleteDialogTitle = ref('')
// 单条删除的目标标识；为空表示批量删除
const deleteTargetId = ref('')
// 批量操作是否进行中
const batchBusy = ref(false)

// 已选条数
const selectedCount = computed(() => selectedIds.value.length)
// 当前页是否已全选
const allSelected = computed(
  () => items.value.length > 0 && items.value.every(item => selectedIds.value.includes(item.id)),
)
// 当前页是否只选了一部分
const partiallySelected = computed(() => selectedCount.value > 0 && !allSelected.value)

// 状态筛选项：全部 + 各状态及其记录数
const statusOptions = computed(() => {
  const values = counts.value || {}
  const all = Object.values(values).reduce((sum, value) => sum + (Number(value) || 0), 0)
  return [
    { value: 'all', label: t('contentAudit.statusAll'), count: all },
    { value: 'reject', label: t('contentAudit.statusReject'), count: values.reject || 0 },
    { value: 'pass', label: t('contentAudit.statusPass'), count: values.pass || 0 },
    { value: 'skipped', label: t('contentAudit.statusSkipped'), count: values.skipped || 0 },
    { value: 'manual', label: t('contentAudit.statusManual'), count: values.manual || 0 },
    { value: 'deleted', label: t('contentAudit.statusDeleted'), count: values.deleted || 0 },
  ]
})

// 档位筛选项：全部 + 四档及其记录数
const tierOptions = computed(() => {
  const values = tierCounts.value || {}
  const all = Object.values(values).reduce((sum, value) => sum + (Number(value) || 0), 0)
  return [
    { value: 'all', label: t('contentAudit.tierAll'), count: all },
    { value: 'reject', label: t('contentAudit.tierReject'), count: values.reject || 0 },
    { value: 'manual', label: t('contentAudit.tierManual'), count: values.manual || 0 },
    { value: 'ai', label: t('contentAudit.tierAi'), count: values.ai || 0 },
    { value: 'system', label: t('contentAudit.tierSystem'), count: values.system || 0 },
  ]
})

// 总页数
const pageCount = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)))
// 当前页第一条记录的序号
const pageStart = computed(() => (total.value === 0 ? 0 : (page.value - 1) * pageSize.value + 1))
// 当前页最后一条记录的序号
const pageEnd = computed(() => Math.min(page.value * pageSize.value, total.value))
// 是否处在某个状态筛选下
const filtered = computed(() => status.value !== 'all')

// 结论标签与配色
const verdictMeta: Record<string, { labelKey: string; color: string }> = {
  reject: { labelKey: 'contentAudit.statusReject', color: 'warning' },
  pass: { labelKey: 'contentAudit.statusPass', color: 'success' },
  skipped: { labelKey: 'contentAudit.statusSkipped', color: 'info' },
  manual: { labelKey: 'contentAudit.statusManual', color: 'primary' },
  deleted: { labelKey: 'contentAudit.statusDeleted', color: 'error' },
}

// 结论文案
function verdictLabel(decision: string): string {
  const meta = verdictMeta[decision] || verdictMeta.reject
  return t(meta.labelKey)
}

// 结论配色
function verdictColor(decision: string): string {
  return (verdictMeta[decision] || verdictMeta.reject).color
}

// 档位标签与配色
const tierMeta: Record<string, { labelKey: string; color: string }> = {
  reject: { labelKey: 'contentAudit.tierReject', color: 'error' },
  manual: { labelKey: 'contentAudit.tierManual', color: 'warning' },
  ai: { labelKey: 'contentAudit.tierAi', color: 'info' },
  system: { labelKey: 'contentAudit.tierSystem', color: 'success' },
}

// 档位文案；空值表示老记录未分档
function tierLabel(value: string): string {
  const meta = tierMeta[value]
  return meta ? t(meta.labelKey) : ''
}

// 档位配色
function tierColor(value: string): string {
  return (tierMeta[value] || { color: 'surface-variant' }).color
}

// 字节转可读大小
function formatSize(bytes: number): string {
  const value = Number(bytes) || 0
  if (value <= 0) return '-'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${size.toFixed(size >= 100 || index === 0 ? 0 : 1)} ${units[index]}`
}

// 秒转可读时长
function formatDuration(seconds: number): string {
  const value = Number(seconds) || 0
  if (value <= 0) return '-'
  const minutes = Math.round(value / 60)
  if (minutes < 60) return t('contentAudit.minutes', { count: minutes })
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return `${hours}${t('contentAudit.hourUnit')}${rest}${t('contentAudit.minuteUnit')}`
}

// 置信度展示
function formatConfidence(value: number): string {
  const ratio = Number(value) || 0
  return `${Math.round(ratio * 100)}%`
}

// 按当前筛选与分页读取记录
async function fetchData() {
  try {
    const data = await contentVerifyList({
      page: page.value,
      count: pageSize.value,
      status: status.value,
      tier: tier.value,
    })
    items.value = data?.items || []
    total.value = data?.total || 0
    pendingSize.value = data?.pending_size || 0
    counts.value = data?.counts || {}
    tierCounts.value = data?.tier_counts || {}
    scoreTotal.value = data?.score_total || 0
  } catch (error) {
    console.error(error)
  } finally {
    loaded.value = true
  }
}

// 处理完一条记录后按当前筛选重读，保证计数与列表一致
async function refreshAfterAction() {
  await fetchData()
}

// 切换状态筛选：回到第一页再读
function selectStatus(value: unknown) {
  status.value = String(value || 'all')
  page.value = 1
  clearSelection()
  void fetchData()
}

// 切换档位筛选：回到第一页再读
function selectTier(value: unknown) {
  tier.value = String(value || 'all')
  page.value = 1
  clearSelection()
  void fetchData()
}

// 翻页
function changePage(value: number) {
  page.value = Math.max(1, Number(value) || 1)
  clearSelection()
  void fetchData()
}

// 切换每页条数：回到第一页再读
function changePageSize(value: number) {
  pageSize.value = Number(value) || PAGE_SIZES[0]
  page.value = 1
  clearSelection()
  void fetchData()
}

// 人工放行：按原路径强制整理
async function handleAccept(item: ContentVerifyItem) {
  if (busyId.value) return
  busyId.value = item.id
  try {
    const result = await acceptContentVerify(item.id)
    if (result?.success) {
      await refreshAfterAction()
    }
  } catch (error) {
    console.error(error)
  } finally {
    busyId.value = ''
  }
}

// 记录是否已勾选
function isSelected(id: string): boolean {
  return selectedIds.value.includes(id)
}

// 勾选或取消勾选一行
function toggleRow(id: string) {
  selectedIds.value = isSelected(id)
    ? selectedIds.value.filter(item => item !== id)
    : [...selectedIds.value, id]
}

// 表头全选只覆盖当前页，避免跨页选中看不见的记录
function toggleAll() {
  selectedIds.value = allSelected.value ? [] : items.value.map(item => item.id)
}

// 清空选择
function clearSelection() {
  selectedIds.value = []
}

// 打开单条删除确认
function openDeleteDialog(item: ContentVerifyItem) {
  deleteTargetId.value = item.id
  deleteDialogTitle.value = t('contentAudit.deleteConfirm', { title: item.title || '-' })
  deleteDialogVisible.value = true
}

// 打开批量删除确认
function openBatchDeleteDialog() {
  if (selectedCount.value === 0) return
  deleteTargetId.value = ''
  deleteDialogTitle.value = t('contentAudit.deleteConfirmBatch', { count: selectedCount.value })
  deleteDialogVisible.value = true
}

// 删除一条记录，返回是否成功
async function deleteOne(id: string, deleteSrc: boolean): Promise<boolean> {
  try {
    const result = await deleteContentVerify(id, deleteSrc)
    return result?.record === 'deleted'
  } catch (error) {
    console.error(error)
    return false
  }
}

// 确认删除：单条与批量走同一个弹窗
async function handleDeleteConfirm(deleteSrc: boolean) {
  deleteDialogVisible.value = false
  const targetId = deleteTargetId.value
  deleteTargetId.value = ''
  if (targetId) {
    busyId.value = targetId
    try {
      if (await deleteOne(targetId, deleteSrc)) {
        selectedIds.value = selectedIds.value.filter(id => id !== targetId)
        await refreshAfterAction()
      }
    } finally {
      busyId.value = ''
    }
    return
  }

  const targets = [...selectedIds.value]
  if (targets.length === 0) return
  batchBusy.value = true
  const failed: string[] = []
  try {
    for (const id of targets) {
      if (!(await deleteOne(id, deleteSrc))) failed.push(id)
    }
    // 失败的行保持选中，方便修正后重试
    selectedIds.value = failed
    if (failed.length > 0) {
      $toast.error(
        t('contentAudit.batchDeleteFailed', { failed: failed.length, total: targets.length }),
      )
    }
    await refreshAfterAction()
  } finally {
    batchBusy.value = false
  }
}

// 批量整理：只处理选中里的待处理行，其余跳过
async function acceptSelected() {
  if (batchBusy.value) return
  const targets = items.value.filter(item => isSelected(item.id) && item.decision === 'reject')
  if (targets.length === 0) {
    $toast.warning(t('contentAudit.noPendingSelected'))
    return
  }
  batchBusy.value = true
  const failed: string[] = []
  try {
    for (const item of targets) {
      try {
        const result = await acceptContentVerify(item.id)
        if (!result?.success) failed.push(item.id)
      } catch (error) {
        console.error(error)
        failed.push(item.id)
      }
    }
    selectedIds.value = failed
    if (failed.length > 0) {
      $toast.error(
        t('contentAudit.batchAcceptFailed', { failed: failed.length, total: targets.length }),
      )
    }
    await refreshAfterAction()
  } finally {
    batchBusy.value = false
  }
}

onMounted(fetchData)
</script>

<template>
  <div class="content-audit-page">
    <VPageContentTitle :title="t('navItems.contentAudit')" class="my-0" />

    <div class="audit-stats">
      <VChip color="warning" variant="tonal" size="small">
        {{ t('contentAudit.pendingCount', { count: counts.reject || 0 }) }}
      </VChip>
      <VChip color="success" variant="tonal" size="small">
        {{ t('contentAudit.passedCount', { count: counts.pass || 0 }) }}
      </VChip>
      <VChip color="info" variant="tonal" size="small">
        {{ t('contentAudit.pendingSize', { size: formatSize(pendingSize) }) }}
      </VChip>
      <VChip variant="tonal" size="small" data-testid="audit-total">
        {{ t('contentAudit.totalCount', { count: total }) }}
      </VChip>
    </div>

    <AppFilterBar :collapsible="false">
      <template #primary>
        <VChipGroup :model-value="status" class="audit-filter" mandatory filter @update:model-value="selectStatus">
          <VChip
            v-for="option in statusOptions"
            :key="option.value"
            :value="option.value"
            size="small"
            variant="tonal"
            :data-testid="`audit-filter-${option.value}`"
          >
            {{ option.label }} {{ option.count }}
          </VChip>
        </VChipGroup>

        <VChipGroup
          :model-value="tier"
          class="audit-filter audit-tier-filter"
          mandatory
          filter
          @update:model-value="selectTier"
        >
          <VChip
            v-for="option in tierOptions"
            :key="option.value"
            :value="option.value"
            size="small"
            variant="tonal"
            :data-testid="`audit-tier-filter-${option.value}`"
          >
            {{ option.label }} {{ option.count }}
          </VChip>
        </VChipGroup>
      </template>
    </AppFilterBar>

    <div v-if="selectedCount > 0" class="audit-selection-bar" data-testid="audit-selection-bar">
      <span class="audit-selection-count">
        {{ t('contentAudit.selectedCount', { count: selectedCount }) }}
      </span>
      <VBtn size="small" variant="tonal" color="primary" :loading="batchBusy" @click="acceptSelected">
        {{ t('contentAudit.batchAccept') }}
      </VBtn>
      <VBtn
        size="small"
        variant="tonal"
        color="error"
        :loading="batchBusy"
        @click="openBatchDeleteDialog"
      >
        {{ t('contentAudit.batchDelete') }}
      </VBtn>
      <VBtn size="small" variant="text" @click="clearSelection">
        {{ t('contentAudit.clearSelection') }}
      </VBtn>
    </div>

    <VCard v-if="items.length > 0" class="audit-table-card">
      <div class="audit-table-wrap">
        <VTable class="audit-table">
          <thead>
            <tr>
              <th class="col-select">
                <VCheckbox
                  :model-value="allSelected"
                  :indeterminate="partiallySelected"
                  density="compact"
                  hide-details
                  :aria-label="t('contentAudit.selectAll')"
                  @update:model-value="toggleAll"
                />
              </th>
              <th class="col-time">{{ t('contentAudit.time') }}</th>
              <th>{{ t('contentAudit.media') }}</th>
              <th>{{ t('contentAudit.conclusion') }}</th>
              <th>{{ t('contentAudit.verdict') }}</th>
              <th>{{ t('contentAudit.evidence') }}</th>
              <th>{{ t('contentAudit.files') }}</th>
              <th>{{ t('contentAudit.path') }}</th>
              <th>{{ t('contentAudit.actions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in items" :key="item.id" :data-testid="`audit-row-${item.id}`">
              <td class="col-select">
                <VCheckbox
                  :model-value="isSelected(item.id)"
                  density="compact"
                  hide-details
                  :aria-label="t('contentAudit.selectRow', { title: item.title || item.id })"
                  @update:model-value="toggleRow(item.id)"
                />
              </td>
              <td class="col-time" :data-testid="`audit-time-${item.id}`">
                {{ item.created_at || '-' }}
              </td>
              <td>
                <div class="media-title">{{ item.title || '-' }}</div>
                <div class="media-meta">
                  {{ item.media_type || '-' }}
                  <span v-if="item.season"> · S{{ item.season }}</span>
                  <span v-if="item.episodes"> · {{ item.episodes }}</span>
                </div>
              </td>
              <td>
                <VChip
                  size="small"
                  variant="tonal"
                  :color="verdictColor(item.decision)"
                  :data-testid="`audit-verdict-${item.id}`"
                >
                  {{ verdictLabel(item.decision) }}
                </VChip>
                <VChip
                  v-if="item.tier"
                  size="small"
                  variant="outlined"
                  class="ml-1"
                  :color="tierColor(item.tier)"
                  :data-testid="`audit-tier-${item.id}`"
                >
                  {{ tierLabel(item.tier) }}
                </VChip>
              </td>
              <td>
                <div class="verdict-reason" :title="item.reason">{{ item.reason || '-' }}</div>
                <div class="media-meta">{{ t('contentAudit.confidence') }}{{ formatConfidence(item.confidence) }}</div>
              </td>
              <td>
                <div :data-testid="`audit-score-${item.id}`">{{ item.score }} / {{ scoreTotal }}</div>
                <div class="media-meta">
                  {{ item.hits?.length ? item.hits.join('、') : t('contentAudit.noHit') }}
                </div>
              </td>
              <td>
                <div>{{ t('contentAudit.fileCount', { count: item.file_count }) }}</div>
                <div class="media-meta">
                  {{ formatSize(item.total_size) }} · {{ formatDuration(item.median_duration) }}
                </div>
              </td>
              <td class="path-cell" :title="item.src">{{ item.src }}</td>
              <td>
                <div v-if="item.decision === 'reject'" class="audit-actions">
                  <VBtn
                    size="small"
                    variant="text"
                    color="primary"
                    :loading="busyId === item.id"
                    :aria-label="t('contentAudit.accept')"
                    @click="handleAccept(item)"
                  >
                    {{ t('contentAudit.accept') }}
                  </VBtn>
                  <VBtn
                    size="small"
                    variant="text"
                    color="error"
                    :loading="busyId === item.id"
                    :aria-label="t('contentAudit.delete')"
                    @click="openDeleteDialog(item)"
                  >
                    {{ t('contentAudit.delete') }}
                  </VBtn>
                </div>
                <span v-else class="media-meta">{{ t('contentAudit.noAction') }}</span>
              </td>
            </tr>
          </tbody>
        </VTable>
      </div>
    </VCard>

    <footer v-if="items.length > 0" class="audit-footer">
      <VSelect
        :model-value="pageSize"
        :items="PAGE_SIZES"
        density="compact"
        variant="solo"
        flat
        rounded="pill"
        hide-details
        class="audit-page-size-select"
        data-testid="audit-page-size"
        :aria-label="t('common.itemsPerPage')"
        @update:model-value="changePageSize"
      />
      <span class="audit-page-info" data-testid="audit-page-info">
        {{ t('contentAudit.pageInfo', { start: pageStart, end: pageEnd, total }) }}
      </span>
      <VPagination
        :model-value="page"
        :length="pageCount"
        :total-visible="7"
        show-first-last-page
        :aria-label="t('contentAudit.pagination')"
        @update:model-value="changePage"
      />
    </footer>

    <NoDataFound
      v-else-if="loaded"
      error-code="200"
      :error-title="filtered ? t('contentAudit.emptyFilteredTitle') : t('contentAudit.emptyTitle')"
      :error-description="
        filtered ? t('contentAudit.emptyFilteredDescription') : t('contentAudit.emptyDescription')
      "
    />

    <TransferHistoryDeleteDialog
      v-model="deleteDialogVisible"
      :title="deleteDialogTitle"
      :modes="DELETE_MODES"
      i18n-scope="contentAudit"
      @delete="handleDeleteConfirm"
    />
  </div>
</template>

<style lang="scss" scoped>
.content-audit-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.audit-stats {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.audit-filter {
  gap: 4px;
}

// 多选操作条：选中后才出现，横向排列在表格上方。
.audit-selection-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border: var(--app-surface-border);
  border-radius: var(--app-vuetify-rounded-pill);
  background: var(--app-grouped-list-background);
}

.audit-selection-count {
  font-size: var(--mp-text-body);
  font-variant-numeric: tabular-nums;
}

// 勾选列只放一个紧凑复选框，宽度固定避免挤动其它列。
.col-select {
  width: 48px;
  padding-inline: 8px !important;
}

// 两组筛选胶囊同在筛选轨道内，行间距沿用页面自身的 16px。
.audit-tier-filter {
  margin-block-start: 16px;
}

// 筛选轨道在这里只承担「筛选落在衬底容器内」的语义，外边距与内边距交给页面自身的间距，保持原有排版。
.content-audit-page :deep(.app-filter-bar) {
  margin: 0;
  padding-block: 0;
}

.audit-footer {
  margin-block-start: auto;
}

.audit-table-card {
  overflow: hidden;
  border: var(--app-surface-border);
  background: var(--app-grouped-list-background);
  box-shadow: var(--app-card-rest-shadow);
}

.audit-table-wrap {
  width: 100%;
  overflow: auto;
  max-height: 68vh;
}

.audit-table {
  width: 100%;
  min-width: 1080px;
}

.audit-table thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  border-bottom: 1px solid rgba(var(--v-theme-on-surface), 0.08);
  background: rgb(var(--v-table-header-background));
  color: rgba(var(--v-theme-on-surface), var(--v-high-emphasis-opacity));
  font-size: var(--mp-text-caption);
  font-weight: 500;
  white-space: nowrap;
}

.audit-table td,
.audit-table th {
  padding: 12px 16px;
  vertical-align: middle;
}

.audit-table tbody td {
  border-bottom: 1px solid rgba(var(--v-theme-on-surface), 0.06);
}

.audit-table tbody tr {
  transition: background-color 160ms ease;
}

.audit-table tbody tr:hover {
  background: var(--app-grouped-list-hover-background);
}

.audit-table tbody tr:last-child td {
  border-bottom: 0;
}

.col-time {
  width: 170px;
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
  font-size: var(--mp-text-caption);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.media-title {
  font-weight: 600;
  line-height: 1.45;
}

.media-meta {
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
  font-size: var(--mp-text-caption);
  line-height: 1.5;
}

.verdict-reason {
  display: -webkit-box;
  overflow: hidden;
  max-width: 360px;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-height: 1.55;
}

.path-cell {
  max-width: 320px;
  overflow: hidden;
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
  font-size: var(--mp-text-caption);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.audit-actions {
  display: flex;
  gap: 4px;
  white-space: nowrap;
}

.audit-footer {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.audit-page-size-select {
  flex: 0 0 108px;
}

.audit-page-size-select :deep(.v-field) {
  border: 0 !important;
  border-radius: var(--app-vuetify-rounded-pill);
  background: var(--app-search-input-background) !important;
  box-shadow: none !important;
  min-block-size: 42px;
}

.audit-page-size-select :deep(.v-field__outline),
.audit-page-size-select :deep(.v-field__overlay) {
  display: none;
}

.audit-page-info {
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
  font-size: var(--mp-text-subbody);
}

.audit-footer :deep(.v-pagination) {
  margin-inline-start: auto;
}

.audit-footer :deep(.v-pagination__item),
.audit-footer :deep(.v-pagination__first),
.audit-footer :deep(.v-pagination__prev),
.audit-footer :deep(.v-pagination__next),
.audit-footer :deep(.v-pagination__last) {
  margin-block: 0;
}
</style>
