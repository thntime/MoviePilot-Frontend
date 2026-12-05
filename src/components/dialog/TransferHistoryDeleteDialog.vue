<script setup lang="ts">
// 删除档位：仅记录、记录+源文件、记录+媒体库文件、记录+源文件+媒体库文件。
type DeleteMode = 'record' | 'source' | 'dest' | 'all'

const props = withDefaults(
  defineProps<{
    modelValue?: boolean
    title?: string
    // 展示哪些档位；内容审核只开放「仅记录」与「记录+下载文件」两档。
    modes?: DeleteMode[]
    // 按钮文案所在的 i18n 命名空间，默认沿用媒体整理的文案。
    i18nScope?: string
  }>(),
  {
    modelValue: true,
    title: '',
    modes: () => ['record', 'source', 'dest', 'all'],
    i18nScope: 'transferHistory',
  },
)

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'delete', deleteSrc: boolean, deleteDest: boolean): void
  (event: 'update:modelValue', value: boolean): void
}>()

const visible = computed({
  get: () => props.modelValue,
  set: value => {
    emit('update:modelValue', value)
    if (!value) emit('close')
  },
})

// 档位与按钮配色、文案键；顺序即按钮顺序。
const DELETE_OPTIONS: { mode: DeleteMode; labelKey: string; color: string }[] = [
  { mode: 'record', labelKey: 'deleteRecordOnly', color: 'primary' },
  { mode: 'source', labelKey: 'deleteSourceOnly', color: 'warning' },
  { mode: 'dest', labelKey: 'deleteDestOnly', color: 'info' },
  { mode: 'all', labelKey: 'deleteAll', color: 'error' },
]

// 当前要展示的档位
const options = computed(() => DELETE_OPTIONS.filter(option => props.modes.includes(option.mode)))

// 选择删除范围并通知调用方执行实际删除。
function selectDeleteMode(mode: DeleteMode) {
  emit('delete', mode === 'source' || mode === 'all', mode === 'dest' || mode === 'all')
}
</script>

<template>
  <VBottomSheet v-if="visible" v-model="visible" inset>
    <VCard class="text-center">
      <VDialogCloseBtn v-model="visible" />
      <VCardTitle class="pe-10">
        {{ props.title }}
      </VCardTitle>
      <div class="d-flex flex-column flex-lg-row justify-center my-3">
        <VBtn
          v-for="option in options"
          :key="option.mode"
          :color="option.color"
          class="mb-2 mx-2"
          @click="selectDeleteMode(option.mode)"
        >
          {{ $t(`${i18nScope}.${option.labelKey}`) }}
        </VBtn>
      </div>
    </VCard>
  </VBottomSheet>
</template>
