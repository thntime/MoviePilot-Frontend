<script setup lang="ts">
import type { Context } from '@/api/types'
import api, { getApiErrorMessage } from '@/api'
import { formatFileSize } from '@/@core/utils/formatters'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

/**
 * 手动添加网盘资源的弹窗：先解析分享链接，确认解析结果后再交给结果页插入列表。
 */
const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  added: [context: Context]
}>()
const { t } = useI18n()

const shareUrl = ref('')
const sharePassword = ref('')
const parsing = ref(false)
const errorMessage = ref('')
// 解析成功但尚未确认添加的候选，确认后才进入结果页列表。
const parsed = ref<Context | null>(null)

const visible = computed({
  get: () => props.modelValue,
  set: value => emit('update:modelValue', value),
})

/** 每次打开都从干净状态开始，避免上次解析结果被误确认。 */
watch(visible, open => {
  if (!open) return
  shareUrl.value = ''
  sharePassword.value = ''
  parsing.value = false
  errorMessage.value = ''
  parsed.value = null
})

async function parseShare() {
  const url = shareUrl.value.trim()
  if (!url) {
    errorMessage.value = t('resource.customResource.urlRequired')
    return
  }
  parsing.value = true
  errorMessage.value = ''
  try {
    parsed.value = await api.post<Context>(
      'search/custom',
      { url, password: sharePassword.value.trim() || undefined },
      { feedback: 'silent' },
    )
  } catch (error) {
    parsed.value = null
    errorMessage.value = getApiErrorMessage(error) || t('resource.customResource.parseFailed')
  } finally {
    parsing.value = false
  }
}

function confirmAdd() {
  if (!parsed.value) return
  emit('added', parsed.value)
  visible.value = false
}

const parsedTitle = computed(() => parsed.value?.torrent_info?.title || '')
const parsedPlatform = computed(() => parsed.value?.torrent_info?.netdisk_platform || '')
const parsedSize = computed(() => formatFileSize(parsed.value?.torrent_info?.size || 0))
// 季集范围由后端识别结果给出，整包没有集号时留空。
const parsedEpisodes = computed(() => parsed.value?.meta_info?.season_episode || '')
</script>

<template>
  <VDialog v-model="visible" max-width="34rem" scrollable>
    <VCard :title="t('resource.customResource.title')">
      <VDialogCloseBtn @click="visible = false" />
      <VCardText class="d-flex flex-column gap-3">
        <VTextField
          v-model="shareUrl"
          :label="t('resource.customResource.urlLabel')"
          :placeholder="t('resource.customResource.urlPlaceholder')"
          density="comfortable"
          clearable
          hide-details="auto"
          @keyup.enter="parseShare"
        />
        <VTextField
          v-model="sharePassword"
          :label="t('resource.customResource.passwordLabel')"
          density="comfortable"
          clearable
          hide-details="auto"
          @keyup.enter="parseShare"
        />
        <VAlert v-if="errorMessage" type="error" variant="tonal" density="compact">
          {{ errorMessage }}
        </VAlert>
        <VCard v-if="parsed" variant="tonal" class="custom-resource-preview">
          <VCardText class="d-flex flex-column gap-1">
            <span class="text-subtitle-2 font-weight-medium break-all">{{ parsedTitle }}</span>
            <span class="text-caption">
              {{ parsedPlatform }}
              <template v-if="parsedSize"> · {{ parsedSize }}</template>
              <template v-if="parsedEpisodes"> · {{ parsedEpisodes }}</template>
            </span>
          </VCardText>
        </VCard>
      </VCardText>
      <VCardActions>
        <VSpacer />
        <VBtn variant="text" color="gray" @click="visible = false">{{ t('common.cancel') }}</VBtn>
        <VBtn
          v-if="!parsed"
          variant="tonal"
          color="primary"
          :loading="parsing"
          :disabled="!shareUrl.trim()"
          @click="parseShare"
        >
          {{ t('resource.customResource.parse') }}
        </VBtn>
        <VBtn v-else variant="tonal" color="primary" @click="confirmAdd">
          {{ t('resource.customResource.add') }}
        </VBtn>
      </VCardActions>
    </VCard>
  </VDialog>
</template>

<style scoped>
.custom-resource-preview {
  word-break: break-word;
}
</style>
