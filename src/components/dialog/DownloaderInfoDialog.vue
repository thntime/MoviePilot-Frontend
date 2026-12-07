<script setup lang="ts">
import api from '@/api'
import type { DownloaderConf, StorageOption } from '@/api/types'
import { listStorageOptions } from '@/api/storage'
import { cloneDeep } from 'lodash-es'
import { useToast } from 'vue-toastification'
import { useI18n } from 'vue-i18n'
import { useDisplay } from 'vuetify'
import { useStorageOptions } from '@/composables/useStorageOptions'
import { resolveStorageReference, splitStorageUri, storageReference } from '@/utils/storage'

// 显示器宽度
const display = useDisplay()

// 获取i18n实例
const { t } = useI18n()
const { catalog: storageCatalog, loadStorageCatalog } = useStorageOptions()
void loadStorageCatalog()

// 定义输入
const props = defineProps({
  modelValue: {
    type: Boolean,
    default: true,
  },
  downloader: {
    type: Object as PropType<DownloaderConf>,
    required: true,
  },
  downloaders: {
    type: Array as PropType<DownloaderConf[]>,
    required: true,
  },
})

// 定义触发的自定义事件
const emit = defineEmits(['update:modelValue', 'close', 'change', 'done'])

// 提示框
const $toast = useToast()

// 网盘平台顺序：与后端 NetdiskPlatform 枚举一致，用于按平台覆盖并发参数。
const netdiskPlatformOrder = ['quark', 'uc', 'pan139', 'pan123', 'pan115', 'guangya', 'baidu', 'xunlei'] as const

// 系统设置里启用的平台；读取失败时保持全部，避免把功能误藏起来。
const enabledNetdiskPlatforms = ref<string[]>([...netdiskPlatformOrder])

// 只渲染启用的平台：被禁用的平台不再提供覆盖入口，已存的覆盖值原样保留。
const netdiskPlatformKeys = computed(() =>
  netdiskPlatformOrder.filter(platform => enabledNetdiskPlatforms.value.includes(platform)),
)

// 读取启用平台集合，与账号设置页共用同一个系统配置项。
async function loadEnabledNetdiskPlatforms() {
  try {
    const result = await api.get<{ value?: string[] }>('system/setting/NetdiskEnabledPlatforms')
    const value = result?.value
    enabledNetdiskPlatforms.value = Array.isArray(value) ? value : [...netdiskPlatformOrder]
  } catch {
    enabledNetdiskPlatforms.value = [...netdiskPlatformOrder]
  }
}

void loadEnabledNetdiskPlatforms()

// 限速输入框按 MB/s 展示：配置里仍存 KB/s，旧值自动换算，0 表示不限速。
const rateLimitMb = computed({
  get: () => Number(downloaderInfo.value.config.rate_limit ?? 0) / 1024,
  set: (value: number | string) => {
    const megabytes = Number(value)
    downloaderInfo.value.config.rate_limit =
      Number.isFinite(megabytes) && megabytes > 0 ? Math.round(megabytes * 1024) : 0
  },
})

// 按时段限速：命中时段用该时段限速，其余时间回落到上面的全局限速。
const speedSchedule = computed(
  () => (downloaderInfo.value.config.speed_schedule ?? []) as Array<{ start: string; end: string; limit: number }>,
)

/** 新增一条时段，默认给一个夜间游戏时段。 */
function addScheduleRow() {
  speedSchedule.value.push({ start: '22:00', end: '02:00', limit: 5 })
}

/** 删除指定时段。 */
function removeScheduleRow(index: number) {
  speedSchedule.value.splice(index, 1)
}

// 网盘下载器按平台覆盖的并发参数；初始化时已保证对象存在，这里只做类型收敛。
const platformThreads = computed(() => (downloaderInfo.value.config.platform_threads ?? {}) as Record<string, number>)
const platformMaxTasks = computed(
  () => (downloaderInfo.value.config.platform_max_tasks ?? {}) as Record<string, number>,
)

// 表单
const downloaderForm = ref()

// 下载器详情弹窗
const downloaderInfoDialog = computed({
  get: () => props.modelValue,
  set: value => {
    emit('update:modelValue', value)
    if (!value) emit('close')
  },
})

// 下载器详情
const downloaderInfo = ref<DownloaderConf>({
  name: '',
  type: '',
  default: false,
  enabled: false,
  config: {},
  path_mapping: [],
})

/** 单行存储 URI 与下载器路径，保留编辑前的类型或实例前缀。 */
interface PathMappingRow {
  id: string
  storage: string
  download: string
}

// 路径映射行数据
const pathMappingRows = ref<PathMappingRow[]>([])
const storages = ref<StorageOption[]>([])
let disposed = false

// 是否明文显示夸克 Cookie
const showQuarkCookie = ref(false)

/** 夸克下载器必须配置账号 Cookie，否则取链与下载都无法进行。 */
const quarkCookieRule = (value: unknown) => {
  const text = String(value ?? '').trim()
  return text.length > 0 || t('downloader.quarkCookieRequired')
}

/** 配置选项只包含公开账号身份，失败时仍保留已有 URI 和类型目录。 */
async function loadStorages(): Promise<void> {
  try {
    const values = await listStorageOptions()
    if (!disposed) storages.value = values
  } catch (error) {
    if (!disposed) console.warn(error)
  }
}

// 已配置账号使用 ID；未配置的旧提供方和未知已有前缀继续可见。
// 路径前缀选项
const prefixOptions = computed(() => {
  const options = storages.value.map(item => ({ title: item.name, value: storageReference(item) }))
  const configuredTypes = new Set(storages.value.map(item => item.type))
  for (const item of storageCatalog.value) {
    if (!configuredTypes.has(item.type)) options.push({ title: item.name_i18n || item.name, value: item.type })
  }
  for (const row of pathMappingRows.value) {
    const value = getStorageReference(row.storage)
    if (!options.some(item => item.value === value)) options.push({ title: value, value })
  }
  return options
})

// 夸克并发连接数候选值（与 YunX 保持一致）
const quarkThreadsOptions = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512]

/** 夸克并发连接数选项，兼容用户已保存的非标准值。 */
const quarkThreadsItems = computed(() => {
  const current = Number(downloaderInfo.value.config?.threads)
  const values = [...quarkThreadsOptions]
  if (Number.isFinite(current) && current > 0 && !values.includes(current)) {
    values.push(current)
    values.sort((a, b) => a - b)
  }
  return values.map(value => ({ title: String(value), value }))
})

/** 已知旧类型显示首实例，未知安全前缀和 Windows 盘符均保持原意。 */
function getStorageReference(path: string) {
  return resolveStorageReference(storages.value, splitStorageUri(path).storage)
}

/** 将存储类型转换为路径前缀。 */
function storage2Prefix(storage: string) {
  return storage === 'local' ? '' : storage + ':'
}

/** 拆分存储路径的前缀和真实路径。 */
function parseStoragePath(path: string): [prefix: string, suffix: string] {
  if (!path) return ['', '']
  const parsed = splitStorageUri(path)
  return [path.slice(0, path.length - parsed.path.length), parsed.path]
}

/** 更新单行路径映射的存储前缀。 */
function updateStoragePrefix(row: PathMappingRow, storage: string) {
  const [, currentSuffix] = parseStoragePath(row.storage)
  const prefix = storage2Prefix(storage)
  row.storage = prefix + currentSuffix
}

/** 更新单行路径映射的存储路径主体。 */
function updateStorageSuffix(row: PathMappingRow, suffix: string) {
  const [currentPrefix] = parseStoragePath(row.storage)
  row.storage = currentPrefix + suffix
}

/** 下载器及本地存储允许 Windows 盘符绝对路径，远端存储保持 POSIX 路径语义。 */
function pathValidationRules(allowWindows: boolean) {
  return [
    (v: string) => !!v || t('downloader.pathMappingRequired'),
    (v: string) =>
      v.startsWith('/') ||
      (allowWindows && /^[A-Za-z]:[\\/]/.test(v)) ||
      t(allowWindows ? 'downloader.windowsPathMappingError' : 'downloader.pathMappingError'),
  ]
}

/** 生成路径映射行使用的临时唯一 ID。 */
function generateId() {
  return Math.random().toString(36).substring(2, 9)
}

/** 初始化下载器新增配置项的兼容默认值。 */
function initializeDownloaderConfigDefaults() {
  if (!['qbittorrent', 'transmission', 'quark', 'netdisk'].includes(downloaderInfo.value.type)) return
  if (!downloaderInfo.value.config) downloaderInfo.value.config = {}
  if (downloaderInfo.value.type === 'qbittorrent' && downloaderInfo.value.config.incomplete_files_ext === undefined)
    downloaderInfo.value.config.incomplete_files_ext = true
  if (downloaderInfo.value.type === 'transmission' && downloaderInfo.value.config.rename_partial_files === undefined)
    downloaderInfo.value.config.rename_partial_files = true
  if (downloaderInfo.value.type === 'quark') {
    if (downloaderInfo.value.config.cookie === undefined) downloaderInfo.value.config.cookie = ''
    if (downloaderInfo.value.config.threads === undefined) downloaderInfo.value.config.threads = 32
    if (downloaderInfo.value.config.rate_limit === undefined) downloaderInfo.value.config.rate_limit = 0
    if (downloaderInfo.value.config.preempt === undefined) downloaderInfo.value.config.preempt = true
  }
  if (downloaderInfo.value.type === 'netdisk') {
    if (downloaderInfo.value.config.threads === undefined) downloaderInfo.value.config.threads = 8
    if (downloaderInfo.value.config.max_tasks === undefined) downloaderInfo.value.config.max_tasks = 3
    if (!downloaderInfo.value.config.platform_threads) downloaderInfo.value.config.platform_threads = {}
    if (!downloaderInfo.value.config.platform_max_tasks) downloaderInfo.value.config.platform_max_tasks = {}
    if (downloaderInfo.value.config.rate_limit === undefined) downloaderInfo.value.config.rate_limit = 0
    if (!Array.isArray(downloaderInfo.value.config.speed_schedule)) downloaderInfo.value.config.speed_schedule = []
    if (downloaderInfo.value.config.preempt === undefined) downloaderInfo.value.config.preempt = true
    if (downloaderInfo.value.config.multi_source === undefined) downloaderInfo.value.config.multi_source = false
    if (downloaderInfo.value.config.transfer_first === undefined) downloaderInfo.value.config.transfer_first = false
  }
}

/** 初始化下载器编辑表单数据。 */
function initializeDownloaderInfo() {
  downloaderInfo.value = cloneDeep(props.downloader)
  initializeDownloaderConfigDefaults()
  pathMappingRows.value = (downloaderInfo.value.path_mapping || []).map(item => ({
    id: generateId(),
    storage: item[0],
    download: item[1],
  }))
}

/** 保存下载器编辑结果并通知父级刷新。 */
async function saveDownloaderInfo() {
  const { valid } = (await downloaderForm.value?.validate()) || { valid: true }
  if (!valid) return

  downloaderInfo.value.path_mapping = pathMappingRows.value.map(row => [row.storage, row.download])

  if (!downloaderInfo.value.name) {
    $toast.error(t('downloader.nameRequired'))
    return
  }
  if (props.downloaders.some(item => item.name === downloaderInfo.value.name && item !== props.downloader)) {
    $toast.error(t('downloader.nameDuplicate'))
    return
  }
  if (downloaderInfo.value.default) {
    props.downloaders.forEach(item => {
      if (item.default && item !== props.downloader) {
        item.default = false
        $toast.info(t('downloader.defaultChanged'))
      }
    })
  }
  downloaderInfoDialog.value = false
  emit('change', downloaderInfo.value, props.downloader.name)
  emit('done')
}

/** 新增一行路径映射。 */
function addPathMapping() {
  pathMappingRows.value.push({
    id: generateId(),
    storage: '',
    download: '',
  })
}

/** 移除指定位置的路径映射。 */
function removePathMapping(index: number) {
  pathMappingRows.value.splice(index, 1)
}

onMounted(() => {
  initializeDownloaderInfo()
  void loadStorages()
})

onBeforeUnmount(() => {
  disposed = true
})
</script>

<template>
  <VDialog
    v-if="downloaderInfoDialog"
    v-model="downloaderInfoDialog"
    scrollable
    max-width="40rem"
    :fullscreen="!display.mdAndUp.value"
  >
    <VCard>
      <VCardItem class="py-2">
        <template #prepend>
          <VIcon icon="mdi-download" class="me-2" />
        </template>
        <VCardTitle>{{ t('common.config') }}</VCardTitle>
        <VCardSubtitle>{{ props.downloader.name }}</VCardSubtitle>
      </VCardItem>
      <VDialogCloseBtn v-model="downloaderInfoDialog" />
      <VDivider />
      <VCardText>
        <VForm ref="downloaderForm">
          <VRow>
            <VCol cols="12" md="6">
              <VSwitch v-model="downloaderInfo.enabled" :label="t('downloader.enabled')" />
            </VCol>
            <VCol cols="12" md="6">
              <VSwitch
                v-model="downloaderInfo.default"
                :label="t('downloader.default')"
                :disabled="!downloaderInfo.enabled"
              />
            </VCol>
          </VRow>
          <VRow v-if="downloaderInfo.type == 'qbittorrent'">
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.name"
                :label="t('downloader.name')"
                :placeholder="t('downloader.nameRequired')"
                :hint="t('downloader.name')"
                persistent-hint
                active
                prepend-inner-icon="mdi-label"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.config.host"
                :label="t('downloader.host')"
                placeholder="http(s)://ip:port"
                :hint="t('downloader.host')"
                persistent-hint
                active
                prepend-inner-icon="mdi-server"
              />
            </VCol>
            <VCol cols="12">
              <VTextField
                v-model="downloaderInfo.config.apikey"
                type="password"
                :label="t('downloader.apiKey')"
                :hint="t('downloader.qbittorrentApiKeyHint')"
                persistent-hint
                active
                prepend-inner-icon="mdi-key-variant"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.config.username"
                :label="t('downloader.username')"
                :hint="t('downloader.username')"
                :disabled="!!downloaderInfo.config.apikey"
                persistent-hint
                active
                prepend-inner-icon="mdi-account"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.config.password"
                type="password"
                :label="t('downloader.password')"
                :hint="t('downloader.password')"
                :disabled="!!downloaderInfo.config.apikey"
                persistent-hint
                active
                prepend-inner-icon="mdi-lock"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VSwitch
                v-model="downloaderInfo.config.category"
                :label="t('downloader.category')"
                :hint="t('downloader.category')"
                persistent-hint
                active
              />
            </VCol>
            <VCol cols="12" md="6">
              <VSwitch
                v-model="downloaderInfo.config.sequentail"
                :label="t('downloader.sequentail')"
                :hint="t('downloader.sequentail')"
                persistent-hint
                active
              />
            </VCol>
            <VCol cols="12" md="6">
              <VSwitch
                v-model="downloaderInfo.config.force_resume"
                :label="t('downloader.force_resume')"
                :hint="t('downloader.force_resume')"
                persistent-hint
                active
              />
            </VCol>
            <VCol cols="12" md="6">
              <VSwitch
                v-model="downloaderInfo.config.first_last_piece"
                :label="t('downloader.first_last_piece')"
                :hint="t('downloader.first_last_piece')"
                persistent-hint
                active
              />
            </VCol>
            <VCol cols="12" md="6">
              <VSwitch
                v-model="downloaderInfo.config.incomplete_files_ext"
                :label="t('downloader.incomplete_files_ext')"
                :hint="t('downloader.incomplete_files_extHint')"
                persistent-hint
                active
              />
            </VCol>
          </VRow>
          <VRow v-else-if="downloaderInfo.type == 'transmission'">
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.name"
                :label="t('downloader.name')"
                :placeholder="t('downloader.nameRequired')"
                :hint="t('downloader.name')"
                persistent-hint
                active
                prepend-inner-icon="mdi-label"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.config.host"
                :label="t('downloader.host')"
                placeholder="http(s)://ip:port"
                :hint="t('downloader.host')"
                persistent-hint
                active
                prepend-inner-icon="mdi-server"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.config.username"
                :label="t('downloader.username')"
                :hint="t('downloader.username')"
                persistent-hint
                active
                prepend-inner-icon="mdi-account"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.config.password"
                type="password"
                :label="t('downloader.password')"
                :hint="t('downloader.password')"
                persistent-hint
                active
                prepend-inner-icon="mdi-lock"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VSwitch
                v-model="downloaderInfo.config.rename_partial_files"
                :label="t('downloader.rename_partial_files')"
                :hint="t('downloader.rename_partial_filesHint')"
                persistent-hint
                active
              />
            </VCol>
          </VRow>
          <VRow v-else-if="downloaderInfo.type == 'rtorrent'">
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.name"
                :label="t('downloader.name')"
                :placeholder="t('downloader.nameRequired')"
                :hint="t('downloader.name')"
                persistent-hint
                active
                prepend-inner-icon="mdi-label"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.config.host"
                :label="t('downloader.host')"
                placeholder="http(s)://ip:port/RPC2"
                :hint="t('downloader.rtorrentHostHint')"
                persistent-hint
                active
                prepend-inner-icon="mdi-server"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.config.username"
                :label="t('downloader.username')"
                :hint="t('downloader.username')"
                persistent-hint
                active
                prepend-inner-icon="mdi-account"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.config.password"
                type="password"
                :label="t('downloader.password')"
                :hint="t('downloader.password')"
                persistent-hint
                active
                prepend-inner-icon="mdi-lock"
              />
            </VCol>
          </VRow>
          <VRow v-else-if="downloaderInfo.type == 'quark'">
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.name"
                :label="t('downloader.name')"
                :placeholder="t('downloader.nameRequired')"
                :hint="t('downloader.name')"
                persistent-hint
                active
                prepend-inner-icon="mdi-label"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.config.cookie"
                :type="showQuarkCookie ? 'text' : 'password'"
                :label="t('downloader.quarkCookie')"
                :hint="t('downloader.quarkCookieHint')"
                :rules="[quarkCookieRule]"
                persistent-hint
                active
                prepend-inner-icon="mdi-cookie"
                :append-inner-icon="showQuarkCookie ? 'mdi-eye-off' : 'mdi-eye'"
                @click:append-inner="showQuarkCookie = !showQuarkCookie"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VSelect
                v-model="downloaderInfo.config.threads"
                :items="quarkThreadsItems"
                :label="t('downloader.quarkThreads')"
                :hint="t('downloader.quarkThreadsHint')"
                persistent-hint
                active
                prepend-inner-icon="mdi-lan-connect"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VTextField
                v-model.number="downloaderInfo.config.rate_limit"
                type="number"
                min="0"
                step="1"
                :label="t('downloader.quarkRateLimit')"
                :hint="t('downloader.quarkRateLimitHint')"
                persistent-hint
                active
                prepend-inner-icon="mdi-speedometer"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VSwitch
                v-model="downloaderInfo.config.preempt"
                :label="t('downloader.quarkPreempt')"
                :hint="t('downloader.quarkPreemptHint')"
                persistent-hint
                active
              />
            </VCol>
          </VRow>
          <VRow v-else-if="downloaderInfo.type == 'netdisk'">
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.name"
                :label="t('downloader.name')"
                :placeholder="t('downloader.nameRequired')"
                :hint="t('downloader.name')"
                persistent-hint
                active
                prepend-inner-icon="mdi-label"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VSelect
                v-model="downloaderInfo.config.threads"
                :items="quarkThreadsItems"
                :label="t('downloader.netdiskThreads')"
                :hint="t('downloader.netdiskThreadsHint')"
                persistent-hint
                active
                prepend-inner-icon="mdi-lan-connect"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VTextField
                v-model.number="downloaderInfo.config.max_tasks"
                type="number"
                min="1"
                max="64"
                step="1"
                :label="t('downloader.netdiskMaxTasks')"
                :hint="t('downloader.netdiskMaxTasksHint')"
                persistent-hint
                active
                prepend-inner-icon="mdi-file-multiple"
              />
            </VCol>
            <VCol cols="12">
              <div class="text-subtitle-2 mt-2">{{ t('downloader.netdiskPlatformOverrides') }}</div>
              <div class="text-caption text-medium-emphasis">
                {{ t('downloader.netdiskPlatformOverridesHint') }}
              </div>
            </VCol>
            <VCol v-for="platform in netdiskPlatformKeys" :key="platform" cols="12" md="6">
              <VRow dense align="center">
                <VCol cols="4" class="text-body-2">{{ t(`torrent.netdiskPlatform.${platform}`) }}</VCol>
                <VCol cols="4">
                  <VTextField
                    v-model.number="platformThreads[platform]"
                    type="number"
                    min="1"
                    max="512"
                    step="1"
                    density="compact"
                    :label="t('downloader.netdiskThreadsShort')"
                  />
                </VCol>
                <VCol cols="4">
                  <VTextField
                    v-model.number="platformMaxTasks[platform]"
                    type="number"
                    min="1"
                    max="64"
                    step="1"
                    density="compact"
                    :label="t('downloader.netdiskMaxTasksShort')"
                  />
                </VCol>
              </VRow>
            </VCol>
            <VCol cols="12" md="6">
              <VTextField
                v-model.number="rateLimitMb"
                type="number"
                min="0"
                step="0.1"
                :label="t('downloader.netdiskRateLimit')"
                :hint="t('downloader.netdiskRateLimitHint')"
                persistent-hint
                active
                prepend-inner-icon="mdi-speedometer"
              />
            </VCol>
            <VCol cols="12">
              <div class="text-subtitle-2 mt-2">{{ t('downloader.netdiskSchedule') }}</div>
              <div class="text-caption text-medium-emphasis">{{ t('downloader.netdiskScheduleHint') }}</div>
            </VCol>
            <VCol v-for="(row, index) in speedSchedule" :key="index" cols="12" md="6">
              <VRow dense align="center">
                <VCol cols="4">
                  <VTextField
                    v-model="row.start"
                    type="time"
                    density="compact"
                    :label="t('downloader.netdiskScheduleStart')"
                  />
                </VCol>
                <VCol cols="4">
                  <VTextField
                    v-model="row.end"
                    type="time"
                    density="compact"
                    :label="t('downloader.netdiskScheduleEnd')"
                  />
                </VCol>
                <VCol cols="3">
                  <VTextField
                    v-model.number="row.limit"
                    type="number"
                    min="0"
                    step="0.5"
                    density="compact"
                    :label="t('downloader.netdiskScheduleLimit')"
                  />
                </VCol>
                <VCol cols="1">
                  <VBtn
                    icon="mdi-delete-outline"
                    variant="text"
                    size="small"
                    :aria-label="t('common.delete')"
                    @click="removeScheduleRow(index)"
                  />
                </VCol>
              </VRow>
            </VCol>
            <VCol cols="12">
              <VBtn variant="tonal" size="small" prepend-icon="mdi-plus" @click="addScheduleRow">
                {{ t('downloader.netdiskScheduleAdd') }}
              </VBtn>
            </VCol>
            <VCol cols="12" md="6">
              <VSwitch
                v-model="downloaderInfo.config.preempt"
                :label="t('downloader.netdiskPreempt')"
                :hint="t('downloader.netdiskPreemptHint')"
                persistent-hint
                active
              />
            </VCol>
            <VCol cols="12" md="6">
              <VSwitch
                v-model="downloaderInfo.config.multi_source"
                :label="t('downloader.netdiskMultiSource')"
                :hint="t('downloader.netdiskMultiSourceHint')"
                persistent-hint
                active
              />
            </VCol>
            <VCol cols="12" md="6">
              <VSwitch
                v-model="downloaderInfo.config.transfer_first"
                :label="t('downloader.netdiskTransferFirst')"
                :hint="t('downloader.netdiskTransferFirstHint')"
                persistent-hint
                active
              />
            </VCol>
            <VCol cols="12">
              <VAlert variant="tonal" color="info" density="compact" :text="t('downloader.netdiskPlatformLimitHint')" />
            </VCol>
          </VRow>
          <VRow v-else>
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.type"
                :label="t('downloader.type')"
                :hint="t('downloader.customTypeHint')"
                persistent-hint
                active
                prepend-inner-icon="mdi-cog"
              />
            </VCol>
            <VCol cols="12" md="6">
              <VTextField
                v-model="downloaderInfo.name"
                :label="t('downloader.name')"
                :hint="t('downloader.nameRequired')"
                persistent-hint
                active
                prepend-inner-icon="mdi-label"
              />
            </VCol>
          </VRow>
          <VRow>
            <VCol cols="12">
              <VDivider class="my-2">
                <span class="text-body-1 font-weight-medium">{{ t('downloader.pathMapping') }}</span>
              </VDivider>

              <div v-if="pathMappingRows.length === 0" class="text-center py-2">
                <VIcon icon="mdi-folder-network" size="48" class="text-disabled mb-1" />
                <div class="text-body-2 text-disabled">{{ t('common.noData') }}</div>
              </div>

              <VCard
                v-for="(row, index) in pathMappingRows"
                :key="row.id"
                variant="outlined"
                class="path-mapping-card my-2"
              >
                <VCardText class="pa-3">
                  <VRow align="center" no-gutters>
                    <VCol cols="12" class="mb-2">
                      <div class="d-flex align-center mb-1">
                        <VIcon icon="mdi-folder-outline" size="18" class="me-1 text-primary" />
                        <span class="text-caption text-medium-emphasis">{{ t('downloader.storagePath') }}</span>
                      </div>
                      <VRow no-gutters>
                        <VCol cols="12" sm="4" class="path-storage-select-col pe-sm-2">
                          <VSelect
                            :model-value="getStorageReference(row.storage)"
                            :items="prefixOptions"
                            density="compact"
                            variant="outlined"
                            hide-details
                            @update:model-value="(v: string) => updateStoragePrefix(row, v)"
                          />
                        </VCol>
                        <VCol cols="12" sm="8">
                          <VTextField
                            :model-value="parseStoragePath(row.storage)[1]"
                            :placeholder="'/path/to/storage'"
                            density="compact"
                            variant="outlined"
                            hide-details="auto"
                            :rules="pathValidationRules(getStorageReference(row.storage) === 'local')"
                            @update:model-value="v => updateStorageSuffix(row, v)"
                          />
                        </VCol>
                      </VRow>
                    </VCol>

                    <VCol cols="12" class="mb-1">
                      <div class="d-flex align-center justify-center my-1">
                        <VIcon icon="mdi-arrow-down" size="18" class="text-medium-emphasis" />
                      </div>
                      <div class="d-flex align-center mb-1">
                        <VIcon icon="mdi-download-outline" size="18" class="me-1 text-success" />
                        <span class="text-caption text-medium-emphasis">{{ t('downloader.downloadPath') }}</span>
                      </div>
                      <VRow no-gutters>
                        <VCol cols="12" sm="4" class="d-none d-sm-block" />
                        <VCol cols="12" sm="8">
                          <VTextField
                            v-model="row.download"
                            :placeholder="'/path/to/download'"
                            density="compact"
                            variant="outlined"
                            hide-details="auto"
                            :rules="pathValidationRules(true)"
                          />
                        </VCol>
                      </VRow>
                    </VCol>

                    <VCol cols="12" class="d-flex justify-end pt-1">
                      <IconBtn variant="text" color="error" size="small" @click="removePathMapping(index)">
                        <VIcon icon="mdi-delete-outline" />
                      </IconBtn>
                    </VCol>
                  </VRow>
                </VCardText>
              </VCard>

              <VBtn
                variant="tonal"
                color="primary"
                prepend-icon="mdi-plus-circle-outline"
                @click="addPathMapping"
                class="mt-1"
                size="small"
              >
                {{ t('common.add') }} {{ t('downloader.pathMapping') }}
              </VBtn>
            </VCol>
          </VRow>
        </VForm>
      </VCardText>
      <VCardActions class="app-dialog-actions">
        <VSpacer />
        <VBtn color="primary" variant="flat" @click="saveDownloaderInfo" prepend-icon="mdi-content-save" class="px-5">
          {{ t('common.save') }}
        </VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>

<style scoped>
.path-mapping-card {
  border-color: rgba(var(--v-border-color), 0.08) !important;
}

@media (max-width: 599.98px) {
  .path-storage-select-col {
    margin-block-end: 8px;
  }
}
</style>
