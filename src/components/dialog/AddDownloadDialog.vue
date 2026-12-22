<script setup lang="ts">
import { filterMusicOptions } from '@/utils/musicFeature'
import { useToast } from 'vue-toastification'
import api, { isApiBusinessFailure, isApiResponse } from '@/api'
import { doneNProgress, startNProgress } from '@/api/nprogress'
import { listDownloadDirectories } from '@/api/storage'
import { auditNetdiskShare, previewNetdiskShare } from '@/api/netdiskFiles'
import { formatEpisodeRanges } from '@/utils/netdisk'
import type { NetdiskShareAuditReport } from '@/api/netdiskFiles'
import type {
  DownloadDirectory,
  DownloaderConf,
  MediaDataSource,
  MediaInfo,
  MusicEntityType,
  TorrentInfo,
} from '@/api/types'
import { formatFileSize } from '@/@core/utils/formatters'
import { VCardTitle, VChip } from 'vuetify/lib/components/index.mjs'
import { useI18n } from 'vue-i18n'
import MediaIdSelector from '../misc/MediaIdSelector.vue'
import {
  buildDownloadDirectoryOptions,
  filterDownloadDirectoryOption,
  toDownloadDirectoryValue,
} from '@/utils/downloadDirectory'
import type { DownloadDirectoryOption } from '@/utils/downloadDirectory'
import { isMediaDataSource, isMusicMediaSource, isValidMediaSourceId } from '@/utils/mediaId'
import { useMediaSources } from '@/composables/useMediaSources'
import { useGlobalSettingsStore } from '@/stores'
import { useConfirm } from '@/composables/useConfirm'

interface DownloadMediaAlternative {
  media_source: string
  media_id: string
  title?: string
  year?: string | null
  type?: string | null
  poster?: string | null
}

interface DownloadAddedData {
  requires_confirmation?: boolean
  alternatives?: DownloadMediaAlternative[]
}

// 多语言支持
const { t } = useI18n()

// 从 provide 中获取全局设置
const globalSettingsStore = useGlobalSettingsStore()
const globalSettings = globalSettingsStore.globalSettings

// 输入参数：媒体或种子可携带已识别的完整身份，供高级选项预填。
const props = defineProps({
  title: String,
  media: Object as PropType<MediaInfo>,
  torrent: Object as PropType<TorrentInfo>,
  musicType: String as PropType<Exclude<MusicEntityType, 'artist'>>,
})

// 媒体类型选择项：自动跟随媒体/种子上下文，其余类型由用户显式指定。
const mediaTypeItems = computed(() =>
  filterMusicOptions([
    { title: t('dialog.reorganize.auto'), value: '' },
    { title: t('dialog.reorganize.movie'), value: '电影' },
    { title: t('dialog.reorganize.tv'), value: '电视剧' },
    { title: t('mediaType.music'), value: '音乐' },
  ]),
)

// 数据源选择项：内置影视/音乐来源 + 插件注册来源，供高级选项手动切换。
const { mediaSourceItems: getMediaSourceItems } = useMediaSources()
const mediaSourceItems = getMediaSourceItems()

/** 获取后台设置中的默认识别数据源，未知值兼容回退到 TheMovieDb。 */
function defaultMediaSource(): MediaDataSource {
  const configuredSource = globalSettings.RECOGNIZE_SOURCE as MediaDataSource
  return mediaSourceItems.value.some(item => item.value === configuredSource) ? configuredSource : 'themoviedb'
}

// 当前媒体类型：音乐决定识别源与音乐实体展示，留空表示自动识别。
type DownloadMediaType = '' | '电影' | '电视剧' | '音乐'

/** 从媒体或种子推导数据源：优先使用随传入的完整身份，否则按类别和识别设置兜底。 */
function deriveMediaSource(media?: MediaInfo, torrent?: TorrentInfo): MediaDataSource {
  if (isMediaDataSource(media?.media_source) && media?.media_id?.trim()) return media.media_source
  if (isMediaDataSource(torrent?.media_source) && torrent?.media_id?.trim()) return torrent.media_source
  if (isMediaDataSource(media?.media_source)) return media.media_source
  if (isMediaDataSource(torrent?.media_source)) return torrent.media_source
  if (torrent?.category === '音乐' || torrent?.category === 'music') return 'musicbrainz'
  return defaultMediaSource()
}

/** 提取媒体或种子携带的完整原生媒体 ID，不从辅助 ID 字段推导。 */
function deriveMediaId(media?: MediaInfo, torrent?: TorrentInfo): string | undefined {
  if (isMediaDataSource(media?.media_source) && media?.media_id?.trim()) return media.media_id.trim()
  if (isMediaDataSource(torrent?.media_source) && torrent?.media_id?.trim()) return torrent.media_id.trim()
  return undefined
}

/** 将媒体类型描述归一为弹窗接受的类型名，未知类型返回 undefined。 */
function resolveDownloadMediaType(type?: string): DownloadMediaType | undefined {
  const normalized = type?.trim().toLowerCase()
  if (['电影', 'movie'].includes(normalized ?? '')) return '电影'
  if (['电视剧', 'tv', 'series'].includes(normalized ?? '')) return '电视剧'
  if (['音乐', 'music'].includes(normalized ?? '')) return '音乐'
  return undefined
}

/** 推导初始媒体类型：音乐源直接归为音乐，影视取媒体/种子携带的类别，未知时留空走自动。 */
function deriveMediaType(source: MediaDataSource, media?: MediaInfo, torrent?: TorrentInfo): DownloadMediaType {
  if (isMusicMediaSource(source)) return '音乐'
  const candidates = [media?.type, torrent?.category]
  for (const type of candidates) {
    const resolved = resolveDownloadMediaType(type)
    if (resolved) return resolved
  }
  return ''
}

// 定义成功和失败事件
const emit = defineEmits(['done', 'error', 'close'])

// 提示框
const $toast = useToast()
const createConfirm = useConfirm()

// 选择的下载器
const selectedDownloader = ref<string | null>(null)

// 选择的保存目录
const selectedDirectory = ref<string | null>(null)

// 下载器
const downloaders = ref<Array<Pick<DownloaderConf, 'name' | 'type'>>>([])

// 所有目录设置
const directories = ref<DownloadDirectory[]>([])

// 是否正在加载
const loading = ref(false)

// 是否显示高级选项
const showAdvancedOptions = ref(false)

// 网盘分享资源可以指定集数，留空表示下载分享内全部文件。
const episodeSelection = ref('')
const aiPreviewLoading = ref(false)
const aiAgentEnabled = computed(() => Boolean(globalSettings.AI_AGENT_ENABLE))
const isNetdiskTorrent = computed(() => props.torrent?.download_type === 'netdisk')
// 分享体检结果：只读比对，不发起下载；空值表示尚未体检。
const auditReport = ref<NetdiskShareAuditReport | null>(null)
const auditLoading = ref(false)

// 当前数据源：优先使用已随媒体或种子传入的完整身份，可在高级选项手动切换。
const mediaSource = ref<MediaDataSource>(
  props.musicType && !props.media ? 'musicbrainz' : deriveMediaSource(props.media, props.torrent),
)

// 当前数据源的原生媒体ID
const mediaId = ref<string | undefined>(deriveMediaId(props.media, props.torrent))

// 无完整媒体上下文时，音乐原生 ID 需要实体命名空间才能区分单曲和专辑。
const musicType = ref<Exclude<MusicEntityType, 'artist'>>(
  (props.media?.music_type || props.musicType) === 'album' ? 'album' : 'recording',
)

// 当前媒体类型：由媒体/种子类别推导，用户可在高级选项显式切换。
const mediaType = ref<DownloadMediaType>(
  props.musicType && !props.media ? '音乐' : deriveMediaType(mediaSource.value, props.media, props.torrent),
)

const isMusicSelection = computed(() => mediaType.value === '音乐' || isMusicMediaSource(mediaSource.value))

const mediaSearchHint = computed(() => props.title || props.torrent?.title || props.media?.title || '')

const musicEntityOptions = computed(() => [
  { title: t('setting.cache.musicType.recording'), value: 'recording' },
  { title: t('setting.cache.musicType.album'), value: 'album' },
])

// 同步媒体选择器返回的媒体类型与音乐实体，避免只保存 ID 后类型与来源不一致。
function handleMediaSelected(item: Pick<MediaInfo, 'type' | 'music_type'>) {
  const typeName = resolveDownloadMediaType(item.type)
  if (typeName) mediaType.value = typeName
  if (item.music_type === 'recording' || item.music_type === 'album') {
    musicType.value = item.music_type
  }
}

// 当前数据源对应的原生ID标签。
const mediaIdLabel = computed(() => {
  const labels: Partial<Record<MediaDataSource, string>> = {
    themoviedb: t('dialog.reorganize.tmdbId'),
    douban: t('dialog.reorganize.doubanId'),
    bangumi: t('dialog.reorganize.bangumiId'),
    anilist: t('dialog.reorganize.anilistId'),
    imdb: 'IMDb ID',
    tvdb: 'TVDB ID',
    musicbrainz: 'MusicBrainz ID',
    theaudiodb: 'TheAudioDB ID',
    doubanmusic: t('dialog.reorganize.doubanId'),
  }
  return labels[mediaSource.value] ?? t('dialog.reorganize.mediaId')
})

// TMDB选择对话框
const mediaSelectorDialog = ref(false)

// 切换数据源时清空上一来源的原生 ID，避免把同一数字误传给新来源；同步刷新保证与 props 回填的顺序一致。
watch(
  mediaSource,
  source => {
    mediaId.value = undefined
    mediaSelectorDialog.value = false
    if (isMusicMediaSource(source)) mediaType.value = '音乐'
  },
  { flush: 'sync' },
)

// 切换类型时保持数据源与类型兼容：音乐用音乐源，影视回退到系统默认识别源。
watch(mediaType, type => {
  if (type === '音乐' && !isMusicMediaSource(mediaSource.value)) {
    mediaSource.value = 'musicbrainz'
  } else if (type !== '音乐' && isMusicMediaSource(mediaSource.value)) {
    mediaSource.value = defaultMediaSource()
  }
})

// 运行中媒体/种子 props 变化时兜底同步身份，弹窗每次打开都是新实例。
watch(
  () => [props.media, props.torrent, props.musicType] as const,
  ([media, torrent, musicHint]) => {
    mediaSource.value = musicHint && !media ? 'musicbrainz' : deriveMediaSource(media, torrent)
    mediaId.value = deriveMediaId(media, torrent)
    mediaType.value = musicHint && !media ? '音乐' : deriveMediaType(mediaSource.value, media, torrent)
    if (media?.music_type === 'recording' || media?.music_type === 'album') {
      musicType.value = media.music_type
    } else if (musicHint) {
      musicType.value = musicHint
    }
  },
)

// 计算按钮图标
const icon = computed(() => (loading.value ? 'mdi-progress-download' : 'mdi-download'))

// 计算按钮文字
const buttonText = computed(() =>
  loading.value ? t('dialog.addDownload.downloading') : t('dialog.addDownload.startDownload'),
)

// 下载确认副标题，未传媒体标题时回退到种子标题。
const dialogSubtitle = computed(() => {
  const siteName = props.torrent?.site_name?.trim()
  const displayTitle = props.title?.trim() || props.torrent?.title?.trim()

  return [siteName, displayTitle].filter(Boolean).join(' - ')
})

// 加载目录设置
async function loadDirectories() {
  try {
    directories.value = await listDownloadDirectories()
  } catch (error) {
    console.log(error)
  }
}

// 保存目录下拉项：Vuetify 的 title 固定为路径，别名标签只在列表项插槽里展示，避免输入框被标签污染
const targetDirectories = computed(() => buildDownloadDirectoryOptions(directories.value))

// VCombobox 选中选项时回传整个对象，这里归一为路径字符串；自由输入和追加子路径保持原样
const selectedDirectoryModel = computed({
  get: () => selectedDirectory.value,
  set: (value: string | DownloadDirectoryOption | null) => {
    selectedDirectory.value = toDownloadDirectoryValue(value)
  },
})

// 调用API查询下载器设置
async function loadDownloaderSetting() {
  try {
    downloaders.value = await api.get<
      Array<Pick<DownloaderConf, 'name' | 'type'>>,
      Array<Pick<DownloaderConf, 'name' | 'type'>>
    >('download/clients')
  } catch (error) {
    console.log(error)
  }
}

// 下载器可选项
const downloaderOptions = computed(() => {
  return downloaders.value.map(item => ({
    title: item.name,
    value: item.name,
  }))
})

// 请求 AI 建议集数，只回填输入框，下载仍由用户确认后手动发起。
async function previewShareEpisodes() {
  const enclosure = props.torrent?.enclosure?.trim()
  if (!aiAgentEnabled.value || !isNetdiskTorrent.value || !enclosure || aiPreviewLoading.value) return

  aiPreviewLoading.value = true
  try {
    const result = await previewNetdiskShare({
      url: enclosure,
      password: props.torrent?.share_password || '',
      platform: props.torrent?.netdisk_platform,
      season: props.media?.season ?? undefined,
      episodes: episodeSelection.value.trim() || undefined,
    })
    const suggestion = result.suggested_episode_selection.trim()
    if (suggestion) {
      episodeSelection.value = suggestion
      $toast.success(t('dialog.addDownload.aiPreviewFilled'))
    } else {
      $toast.warning(t('dialog.addDownload.aiPreviewEmpty'))
    }
  } catch {
    $toast.error(t('dialog.addDownload.aiPreviewFailed'))
  } finally {
    aiPreviewLoading.value = false
  }
}

// 体检目标季：多季分享只填当前季，避免把别的季的集号填进单季输入框。
const auditSeason = computed(() => {
  const value = Number(props.media?.season)
  return Number.isFinite(value) && value > 0 ? value : 1
})

// 自动体检的身份：只在网盘分享、已知媒体、电视剧三者齐备时给出。
const auditIdentity = computed(() => {
  if (!isNetdiskTorrent.value) return null
  const mediaTypeName = resolveDownloadMediaType(props.media?.type || props.torrent?.category)
  if (mediaTypeName !== '电视剧') return null
  const source = props.media?.media_source || props.torrent?.media_source
  const mediaId = (props.media?.media_id || props.torrent?.media_id || '').trim()
  if (!isMediaDataSource(source) || !mediaId) return null
  return { media_source: source, media_id: mediaId, mtype: '电视剧' }
})

// 当前季的缺口；报告没有按季数据时退回跨季合并列表。
const auditSeasonGap = computed(() => {
  const media = auditReport.value?.media?.[0]
  if (!media) return null
  const gap = (media.season_gaps || []).find(item => item.season === auditSeason.value)
  if (gap) return gap
  if (media.seasons.length > 1) return null
  return {
    season: auditSeason.value,
    missing_episodes: media.missing_episodes,
    existing_episodes: media.existing_episodes,
  }
})

// 体检主结论：只展示第一个媒体分组，多分组时补一个数量提示。
const auditSummary = computed(() => {
  const report = auditReport.value
  if (!report || !report.media.length) return ''
  const media = report.media[0]
  const parts: string[] = []
  if (!media.recognized) {
    parts.push(t('dialog.addDownload.shareAuditUnrecognized'))
  } else if (media.type === '电影') {
    parts.push(media.title || t('dialog.addDownload.shareAuditUnrecognized'))
  } else {
    parts.push(media.title || t('dialog.addDownload.shareAuditUnrecognized'))
    const gap = auditSeasonGap.value
    const shareCount = media.seasons.find(item => item.season === auditSeason.value)?.episodes.length ?? 0
    if (shareCount) {
      parts.push(t('dialog.addDownload.shareAuditShareCount', { count: shareCount }))
    }
    if (gap?.existing_episodes.length) {
      parts.push(t('dialog.addDownload.shareAuditExisting', { count: gap.existing_episodes.length }))
    }
    if (gap?.missing_episodes.length) {
      parts.push(
        t('dialog.addDownload.shareAuditMissing', { episodes: formatEpisodeRanges(gap.missing_episodes) }),
      )
    } else if (media.library_evidence === 'none') {
      parts.push(t('dialog.addDownload.shareAuditUnconfirmed'))
    } else {
      parts.push(t('dialog.addDownload.shareAuditComplete'))
    }
  }
  if (report.media.length > 1) {
    parts.push(`+${report.media.length - 1}`)
  }
  return parts.join(' · ')
})

// 可直接填入集数框的缺失集文本；只取当前季，避免多季重号混填。
const auditMissingSelection = computed(() => {
  const gap = auditSeasonGap.value
  if (!gap) return ''
  return formatEpisodeRanges(gap.missing_episodes)
})

/**
 * 请求分享体检，只展示结论，不发起下载。
 *
 * @param auto 是否由打开对话框自动触发；自动触发失败或为空时不弹错误提示。
 */
async function runShareAudit(auto = false) {
  const enclosure = props.torrent?.enclosure?.trim()
  if (!isNetdiskTorrent.value || !enclosure || auditLoading.value) return
  if (auto && !auditIdentity.value) return

  auditLoading.value = true
  try {
    const identity = auditIdentity.value
    const explicitSeason = Number(props.media?.season)
    auditReport.value = await auditNetdiskShare({
      url: enclosure,
      password: props.torrent?.share_password || '',
      platform: props.torrent?.netdisk_platform,
      media_source: identity?.media_source,
      media_id: identity?.media_id,
      mtype: identity?.mtype,
      title: identity ? props.media?.title : undefined,
      year: identity && props.media?.year ? String(props.media.year) : undefined,
      season: Number.isFinite(explicitSeason) && explicitSeason > 0 ? explicitSeason : undefined,
    })
    if (!auditReport.value || !auditReport.value.media.length) {
      if (!auto) $toast.warning(t('dialog.addDownload.shareAuditEmpty'))
      return
    }
    // 只填空输入框，不覆盖用户已经手填的集数。
    const selection = auditMissingSelection.value
    if (selection && !episodeSelection.value.trim()) {
      episodeSelection.value = selection
    }
  } catch {
    auditReport.value = null
    if (!auto) $toast.error(t('dialog.addDownload.shareAuditFailed'))
  } finally {
    auditLoading.value = false
  }
}

// 打开对话框即按已知媒体体检，缺失集直接预填；没有媒体身份时保持手填。
onMounted(() => {
  if (auditIdentity.value) void runShareAudit(true)
})

// 只下缺失集：把缺失集回填到集数输入框，下载仍由用户确认后发起。
function fillMissingEpisodes() {
  const selection = auditMissingSelection.value
  if (!selection) return
  episodeSelection.value = selection
  $toast.success(t('dialog.addDownload.aiPreviewFilled'))
}

// 添加下载
// 同名多版本待选择列表；非空时渲染版本选择层
const alternativeVersions = ref<DownloadMediaAlternative[]>([])
// 版本选择的完成回调，选完（或取消）后继续提交流程
let alternativeResolver: ((value: DownloadMediaAlternative | null) => void) | null = null

// 弹出版本选择层，返回用户选中的版本；取消返回 null
function pickAlternativeVersion(
  alternatives: DownloadMediaAlternative[],
): Promise<DownloadMediaAlternative | null> {
  alternativeVersions.value = alternatives
  return new Promise(resolve => {
    alternativeResolver = resolve
  })
}

// 选中一个版本，关闭选择层并继续提交
function chooseAlternativeVersion(item: DownloadMediaAlternative) {
  const resolver = alternativeResolver
  alternativeResolver = null
  alternativeVersions.value = []
  resolver?.(item)
}

// 取消版本选择，中止本次下载
function cancelAlternativeVersion() {
  const resolver = alternativeResolver
  alternativeResolver = null
  alternativeVersions.value = []
  resolver?.(null)
}

// 版本条目的展示文案：标题 (年份) 类型
function alternativeLabel(item: DownloadMediaAlternative): string {
  const parts = [item.title]
  if (item.year) parts.push(`(${item.year})`)
  if (item.type) parts.push(item.type)
  return parts.filter(Boolean).join(' ')
}

async function addDownload() {
  startNProgress()
  loading.value = true
  try {
    const payload: {
      downloader: string | null
      media_id?: string
      media_in?: MediaInfo
      media_source?: MediaDataSource
      music_type?: Exclude<MusicEntityType, 'artist'>
      allow_unrecognized?: boolean
      save_path: string | null
      episode_selection?: string
      torrent_in: TorrentInfo | undefined
    } = {
      torrent_in: props.torrent,
      downloader: selectedDownloader.value,
      save_path: selectedDirectory.value,
    }

    // 网盘分享可以只下载指定集数，留空表示整包。
    const normalizedEpisodes = episodeSelection.value.trim()
    if (isNetdiskTorrent.value && normalizedEpisodes) {
      payload.episode_selection = normalizedEpisodes
    }

    if (props.media) {
      payload.media_in = props.media
    }

    const normalizedMediaId = mediaId.value?.trim()
    if (normalizedMediaId && isValidMediaSourceId(normalizedMediaId, mediaSource.value)) {
      payload.media_source = mediaSource.value
      payload.media_id = normalizedMediaId
    }
    if (isMusicSelection.value) payload.music_type = musicType.value

    const endpoint = props.media ? 'download/' : 'download/add'

    try {
      await api.post<null>(endpoint, payload, { feedback: 'silent' })
    } catch (error) {
      if (
        !isApiBusinessFailure(error) ||
        !isApiResponse<DownloadAddedData>(error.payload) ||
        error.payload.data?.requires_confirmation !== true
      ) {
        throw error
      }

      // 同名多版本：后端拒绝静默挑版本，让用户选一个再带身份复提。
      const alternatives = error.payload.data?.alternatives || []
      if (Array.isArray(alternatives) && alternatives.length > 0) {
        const picked = await pickAlternativeVersion(alternatives)
        if (!picked) return
        payload.media_source = picked.media_source as typeof payload.media_source
        payload.media_id = picked.media_id
        await api.post<null>(endpoint, payload, { feedback: 'silent' })
      } else {
        const confirmed = await createConfirm({
          type: 'warn',
          title: t('dialog.addDownload.unrecognizedTitle'),
          content: t('dialog.addDownload.unrecognizedContent'),
          confirmText: t('dialog.addDownload.continueDownload'),
        })
        if (!confirmed) return

        payload.allow_unrecognized = true
        await api.post<null>(endpoint, payload, { feedback: 'silent' })
      }
    }

    // 添加下载成功
    $toast.success(
      t('dialog.addDownload.downloadSuccess', { site: props.torrent?.site_name, title: props.torrent?.title }),
    )
    // 下载成功，返回链接
    emit('done', props.torrent?.enclosure)
  } catch (error) {
    console.error(error)
    const message = error instanceof Error ? error.message : String(error)
    $toast.error(
      t('dialog.addDownload.downloadFailed', {
        site: props.torrent?.site_name,
        title: props.torrent?.title,
        message,
      }),
    )
    emit('error', message)
  } finally {
    loading.value = false
    doneNProgress()
  }
}

onMounted(() => {
  loadDirectories()
  loadDownloaderSetting()
})
</script>
<template>
  <VDialog max-width="35rem" scrollable>
    <VCard>
      <VCardItem class="py-2">
        <template #prepend>
          <VIcon icon="mdi-monitor-arrow-down-variant" class="me-2" />
        </template>
        <VCardTitle>{{ t('dialog.addDownload.confirmDownload') }}</VCardTitle>
        <VCardSubtitle>{{ dialogSubtitle }}</VCardSubtitle>
      </VCardItem>
      <VDialogCloseBtn @click="emit('close')" />
      <VDivider />
      <VCardText>
        <VList lines="one">
          <VListItem>
            <template #prepend>
              <VIcon icon="mdi-web"></VIcon>
            </template>
            <VListItemTitle>
              <span class="whitespace-break-spaces me-2">{{ torrent?.title }}</span>
              <span class="text-green-700 ms-2 text-sm">↑{{ torrent?.seeders }}</span>
              <span class="text-orange-700 ms-2 text-sm">↓{{ torrent?.peers }}</span>
            </VListItemTitle>
          </VListItem>
          <VListItem v-if="torrent?.description">
            <template #prepend>
              <VIcon icon="mdi-subtitles-outline"></VIcon>
            </template>
            <VListItemTitle>
              <span class="text-body-2 whitespace-break-spaces">{{ torrent?.description }}</span>
            </VListItemTitle>
          </VListItem>
          <VListItem v-if="torrent?.size">
            <template #prepend>
              <VIcon icon="mdi-database"></VIcon>
            </template>
            <VListItemTitle>
              <span class="text-body-2">
                <VChip variant="tonal" label>
                  {{ formatFileSize(torrent?.size || 0) }}
                </VChip>
              </span>
            </VListItemTitle>
          </VListItem>
        </VList>
        <VRow class="px-5">
          <VCol cols="12" md="6">
            <VSelect
              v-model="selectedDownloader"
              :items="downloaderOptions"
              :label="t('dialog.addDownload.downloader')"
              variant="underlined"
              :placeholder="t('dialog.addDownload.defaultPlaceholder')"
              density="comfortable"
              prepend-inner-icon="mdi-download"
            />
          </VCol>
          <VCol cols="12" md="6">
            <VCombobox
              v-model="selectedDirectoryModel"
              :items="targetDirectories"
              item-title="value"
              item-value="value"
              :custom-filter="filterDownloadDirectoryOption"
              :label="t('dialog.addDownload.saveDirectory')"
              :placeholder="t('dialog.addDownload.autoPlaceholder')"
              variant="underlined"
              density="comfortable"
              prepend-inner-icon="mdi-folder"
            >
              <template #item="{ props: itemProps, item }">
                <VListItem v-bind="itemProps" role="option" :title="item.raw.title" />
              </template>
            </VCombobox>
          </VCol>
          <VCol v-if="isNetdiskTorrent" cols="12">
            <VTextField
              v-model="episodeSelection"
              :label="t('dialog.addDownload.episodeSelection')"
              :placeholder="t('dialog.addDownload.episodeSelectionPlaceholder')"
              :hint="t('dialog.addDownload.episodeSelectionHint')"
              persistent-hint
              variant="underlined"
              density="comfortable"
              prepend-inner-icon="mdi-numeric"
            />
            <VBtn
              v-if="aiAgentEnabled"
              data-testid="netdisk-ai-preview"
              class="mt-1"
              color="primary"
              density="compact"
              prepend-icon="mdi-auto-fix"
              size="small"
              variant="text"
              :loading="aiPreviewLoading"
              :disabled="!props.torrent?.enclosure"
              @click="previewShareEpisodes"
            >
              {{ t('dialog.addDownload.aiPreview') }}
            </VBtn>
            <VBtn
              data-testid="netdisk-share-audit"
              class="mt-1 ml-1"
              color="secondary"
              density="compact"
              prepend-icon="mdi-stethoscope"
              size="small"
              variant="text"
              :loading="auditLoading"
              :disabled="!props.torrent?.enclosure"
              @click="runShareAudit()"
            >
              {{ auditReport ? t('dialog.addDownload.shareAuditRerun') : t('dialog.addDownload.shareAudit') }}
            </VBtn>
            <VAlert
              v-if="auditSummary"
              data-testid="netdisk-share-audit-summary"
              class="mt-2"
              density="compact"
              type="info"
              variant="tonal"
            >
              {{ auditSummary }}
              <VBtn
                v-if="auditMissingSelection"
                data-testid="netdisk-share-audit-fill"
                class="ml-2"
                color="primary"
                density="compact"
                size="small"
                variant="flat"
                @click="fillMissingEpisodes"
              >
                {{ t('dialog.addDownload.shareAuditFillMissing') }}
              </VBtn>
            </VAlert>
          </VCol>
        </VRow>
        <VRow class="px-5 mt-2">
          <VCol cols="12">
            <VBtn
              variant="text"
              :prepend-icon="showAdvancedOptions ? 'mdi-chevron-up' : 'mdi-chevron-down'"
              @click="showAdvancedOptions = !showAdvancedOptions"
            >
              {{
                showAdvancedOptions
                  ? t('dialog.addDownload.hideAdvancedOptions')
                  : t('dialog.addDownload.showAdvancedOptions')
              }}
            </VBtn>
          </VCol>
        </VRow>
        <VRow v-show="showAdvancedOptions" class="px-5">
          <VCol cols="12" md="6">
            <VSelect
              v-model="mediaType"
              :items="mediaTypeItems"
              :label="t('dialog.reorganize.mediaType')"
              prepend-inner-icon="mdi-movie-open"
              variant="underlined"
              density="comfortable"
            />
          </VCol>
          <VCol cols="12" md="6">
            <VSelect
              v-model="mediaSource"
              :items="mediaSourceItems"
              :label="t('dialog.reorganize.mediaSource')"
              prepend-inner-icon="mdi-database-search"
              variant="underlined"
              density="comfortable"
            />
          </VCol>
          <VCol v-if="isMusicSelection" cols="12" md="6">
            <VSelect
              v-model="musicType"
              :items="musicEntityOptions"
              :label="t('dialog.reorganize.musicEntity')"
              prepend-inner-icon="mdi-music-box-multiple-outline"
              variant="underlined"
              density="comfortable"
            />
          </VCol>
          <VCol cols="12" :md="isMusicSelection ? 6 : 12">
            <VTextField
              v-model="mediaId"
              :disabled="mediaType === ''"
              :label="mediaIdLabel"
              :placeholder="t('dialog.reorganize.mediaIdPlaceholder')"
              :rules="[
                (value: any) => isValidMediaSourceId(value, mediaSource) || t('dialog.reorganize.mediaIdInvalid'),
              ]"
              append-inner-icon="mdi-magnify"
              prepend-inner-icon="mdi-identifier"
              variant="underlined"
              density="comfortable"
              @click:append-inner="mediaSelectorDialog = true"
            />
          </VCol>
        </VRow>
      </VCardText>
      <VCardText class="text-center">
        <VBtn variant="elevated" :disabled="loading" @click="addDownload" :prepend-icon="icon" class="px-5">
          {{ buttonText }}
        </VBtn>
      </VCardText>
    </VCard>
    <!-- 媒体ID选择器 -->
    <VDialog v-model="mediaSelectorDialog" width="40rem" scrollable max-height="85vh">
      <MediaIdSelector
        v-model="mediaId"
        :type="mediaSource"
        :music-types="isMusicSelection ? [musicType] : undefined"
        :initial-keyword="isMusicSelection ? mediaSearchHint : undefined"
        @select="handleMediaSelected"
        @close="mediaSelectorDialog = false"
      />
    </VDialog>
    <!-- 同名多版本选择层 -->
    <VDialog
      :model-value="alternativeVersions.length > 0"
      width="30rem"
      persistent
      data-testid="alternative-version-dialog"
    >
      <VCard>
        <VCardTitle>{{ t('dialog.addDownload.ambiguousTitle') }}</VCardTitle>
        <VCardText>
          <div class="text-body-2 text-medium-emphasis mb-3">
            {{ t('dialog.addDownload.ambiguousContent') }}
          </div>
          <div class="d-flex flex-column gap-2">
            <VBtn
              v-for="item in alternativeVersions"
              :key="`${item.media_source}:${item.media_id}`"
              variant="tonal"
              block
              :data-testid="`alternative-version-${item.media_id}`"
              @click="chooseAlternativeVersion(item)"
            >
              {{ alternativeLabel(item) }}
            </VBtn>
          </div>
        </VCardText>
        <VCardActions>
          <VSpacer />
          <VBtn variant="text" data-testid="alternative-version-cancel" @click="cancelAlternativeVersion">
            {{ t('dialog.addDownload.ambiguousCancel') }}
          </VBtn>
        </VCardActions>
      </VCard>
    </VDialog>
  </VDialog>
</template>
