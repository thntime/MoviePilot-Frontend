<script lang="ts" setup>
import api from '@/api'
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useToast } from 'vue-toastification'

/** 网盘下载器全局限速的读取与保存结果，数值单位为 KB/s。 */
interface NetdiskRateLimitData {
  rate_limit_kb: number
  effective_limit_kb: number
  scheduled: boolean
  schedule_enabled: boolean
}

/** 快捷限速预设，数值单位为 MB/s；0 表示不限速。 */
const RATE_LIMIT_PRESETS = [0, 5, 10, 20] as const
/** 保存成功后的短暂反馈时长，之后按钮恢复为可再次应用的常规状态。 */
const RATE_LIMIT_SAVED_FEEDBACK_MS = 1800

const props = withDefaults(defineProps<{ active?: boolean }>(), { active: true })

const { t } = useI18n()
const $toast = useToast()
const inputId = useId()
const hintId = useId()
const scheduleHintId = useId()

const rateLimitState = ref<NetdiskRateLimitData | null>(null)
const rateLimitInput = ref('')
const rateLimitLoading = ref(false)
const rateLimitSaving = ref(false)
const scheduleSaving = ref(false)
const rateLimitJustSaved = ref(false)
const rateLimitInputEl = ref<HTMLInputElement | null>(null)
let savedFeedbackTimer: ReturnType<typeof setTimeout> | undefined

/** 把 KB/s 配置换算成输入框展示的 MB/s，最多保留三位小数。 */
function formatRateLimitMb(kilobytes: number) {
  return String(Number((kilobytes / 1024).toFixed(3)))
}

const effectiveRateLimitMb = computed(() => formatRateLimitMb(rateLimitState.value?.effective_limit_kb ?? 0))
const rateLimitBusy = computed(() => rateLimitSaving.value || scheduleSaving.value)
const rateLimitDisabled = computed(() => rateLimitBusy.value || rateLimitLoading.value)
const isRateLimitDirty = computed(() => {
  if (!rateLimitState.value) return false
  const raw = String(rateLimitInput.value ?? '').trim()
  if (!raw) return true
  return Number(raw) !== Number(formatRateLimitMb(rateLimitState.value.rate_limit_kb))
})

/** 输入值与快捷预设一致时高亮该预设，空值或非法值不点亮任何预设。 */
function isPresetActive(value: number) {
  const raw = String(rateLimitInput.value ?? '').trim()
  return raw !== '' && Number(raw) === value
}

function clearSavedFeedback() {
  if (savedFeedbackTimer !== undefined) {
    clearTimeout(savedFeedbackTimer)
    savedFeedbackTimer = undefined
  }
  rateLimitJustSaved.value = false
}

function showSavedFeedback() {
  clearSavedFeedback()
  rateLimitJustSaved.value = true
  savedFeedbackTimer = setTimeout(() => {
    rateLimitJustSaved.value = false
    savedFeedbackTimer = undefined
  }, RATE_LIMIT_SAVED_FEEDBACK_MS)
}

/** 只在收到服务端响应后更新输入与生效提示，避免把用户输入误当成已保存值。 */
function applyRateLimitState(state: NetdiskRateLimitData) {
  rateLimitState.value = state
  rateLimitInput.value = formatRateLimitMb(state.rate_limit_kb)
}

/** 读取与设置页同一份网盘下载器 rate_limit，以及当前时段的生效值。 */
async function loadNetdiskRateLimit() {
  if (!props.active || rateLimitLoading.value) return
  rateLimitLoading.value = true
  clearSavedFeedback()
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

/** 保存全局限速；请求在途时禁用控件并丢弃重复提交。 */
async function saveNetdiskRateLimit() {
  if (rateLimitDisabled.value) return
  const raw = String(rateLimitInput.value ?? '').trim()
  const megabytes = Number(raw)
  if (!raw || !Number.isFinite(megabytes) || megabytes < 0) {
    $toast.error(t('downloading.rateLimitInvalid'))
    return
  }

  clearSavedFeedback()
  rateLimitSaving.value = true
  try {
    const state = await api.put<NetdiskRateLimitData>(
      'download/netdisk/rate-limit',
      { rate_limit_kb: Math.round(megabytes * 1024) },
      { feedback: 'silent' },
    )
    applyRateLimitState(state)
    showSavedFeedback()
    $toast.success(t('downloading.rateLimitSaved'))
  } catch (error) {
    console.error(error)
    $toast.error(t('downloading.rateLimitSaveFailed'))
  } finally {
    rateLimitSaving.value = false
  }
}

/** 只保存时段开关，成功时只更新状态，不覆盖输入框里尚未应用的限速值。 */
async function toggleScheduleEnabled() {
  if (!rateLimitState.value || rateLimitDisabled.value) return
  const next = !rateLimitState.value.schedule_enabled
  clearSavedFeedback()
  scheduleSaving.value = true
  try {
    const state = await api.put<NetdiskRateLimitData>(
      'download/netdisk/rate-limit',
      { schedule_enabled: next },
      { feedback: 'silent' },
    )
    rateLimitState.value = state
    $toast.success(t('downloading.rateLimitScheduleSaved'))
  } catch (error) {
    console.error(error)
    $toast.error(t('downloading.rateLimitScheduleSaveFailed'))
  } finally {
    scheduleSaving.value = false
  }
}

/**
 * 聚焦时全选当前数值，输入新限速值无需先手动删除旧值。
 * 原生 number 输入不支持选区 API，聚焦期间临时切到 text，失焦后恢复数字输入。
 */
function selectRateLimitInput(event: FocusEvent) {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  if (target.type === 'number') target.type = 'text'
  target.select()
}

/** 失焦后恢复 number 输入，并同步浏览器可能清理掉的非法字符，避免提交旧文本。 */
function restoreRateLimitInputType(event: FocusEvent) {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  target.type = 'number'
  rateLimitInput.value = target.value
}

/** 用户手动编辑后撤销保存成功反馈，避免旧状态覆盖新的待提交数值。 */
function handleRateLimitInput() {
  clearSavedFeedback()
}

/** 快捷预设只填入输入框，仍由用户按回车或点击「应用」确认提交。 */
async function applyRateLimitPreset(value: number) {
  if (rateLimitDisabled.value) return
  clearSavedFeedback()
  rateLimitInput.value = String(value)
  await nextTick()
  rateLimitInputEl.value?.focus()
}

// 只有当前活动页签才读取；切回页签时重新获取服务端值，不把旧响应当保存成功。
watch(
  () => props.active,
  active => {
    if (active) void loadNetdiskRateLimit()
    else clearSavedFeedback()
  },
  { immediate: true },
)

onBeforeUnmount(clearSavedFeedback)
</script>

<template>
  <section
    v-if="rateLimitState"
    class="rate-limit"
    :class="{ 'is-dirty': isRateLimitDirty, 'is-saved': rateLimitJustSaved }"
    data-testid="netdisk-rate-limit"
    :aria-busy="rateLimitBusy"
  >
    <div class="rate-limit__heading">
      <div class="rate-limit__title-group">
        <span class="rate-limit__glyph" aria-hidden="true">
          <VIcon icon="mdi-speedometer" size="15" />
        </span>
        <label class="rate-limit__title" :for="inputId">{{ t('downloading.rateLimitTitle') }}</label>
        <span
          v-if="rateLimitState.scheduled && rateLimitState.schedule_enabled"
          class="rate-limit__badge num"
          data-testid="netdisk-rate-limit-scheduled"
          :title="t('downloading.rateLimitScheduledHint', { limit: effectiveRateLimitMb })"
        >
          {{ t('downloading.rateLimitScheduledBadge', { limit: effectiveRateLimitMb }) }}
        </span>
      </div>
      <span :id="hintId" class="rate-limit__hint">{{ t('downloading.rateLimitHint') }}</span>
    </div>

    <div class="rate-limit__body">
      <div class="rate-limit__control">
        <input
          :id="inputId"
          ref="rateLimitInputEl"
          v-model="rateLimitInput"
          class="rate-limit__input num"
          type="number"
          min="0"
          step="0.1"
          inputmode="decimal"
          autocomplete="off"
          :placeholder="t('downloading.rateLimitPlaceholder')"
          :aria-describedby="hintId"
          :disabled="rateLimitDisabled"
          @input="handleRateLimitInput"
          @focus="selectRateLimitInput"
          @blur="restoreRateLimitInputType"
          @keydown.enter.prevent="saveNetdiskRateLimit"
        />
        <span class="rate-limit__unit" aria-hidden="true">MB/s</span>
        <button
          type="button"
          class="rate-limit__apply"
          :class="{ 'is-saved': rateLimitJustSaved }"
          data-testid="netdisk-rate-limit-save"
          :disabled="rateLimitDisabled"
          :aria-busy="rateLimitSaving"
          @click="saveNetdiskRateLimit"
        >
          <span v-if="rateLimitSaving" class="rate-limit__spinner" aria-hidden="true"></span>
          <VIcon v-else-if="rateLimitJustSaved" icon="mdi-check-bold" size="15" />
          <span class="rate-limit__apply-label" aria-live="polite">
            {{
              rateLimitSaving
                ? t('downloading.rateLimitApplying')
                : rateLimitJustSaved
                  ? t('downloading.rateLimitApplied')
                  : t('downloading.rateLimitApply')
            }}
          </span>
        </button>
      </div>

      <div class="rate-limit__presets" role="group" :aria-label="t('downloading.rateLimitQuick')">
        <span class="rate-limit__quick" aria-hidden="true">{{ t('downloading.rateLimitQuick') }}</span>
        <button
          v-for="preset in RATE_LIMIT_PRESETS"
          :key="preset"
          type="button"
          class="rate-limit__preset num"
          :class="{ 'is-active': isPresetActive(preset) }"
          :data-testid="`rate-limit-preset-${preset}`"
          :aria-label="
            preset === 0
              ? t('downloading.rateLimitUnlimitedAria')
              : t('downloading.rateLimitPresetAria', { value: preset })
          "
          :aria-pressed="isPresetActive(preset)"
          :disabled="rateLimitDisabled"
          @click="applyRateLimitPreset(preset)"
        >
          {{ preset === 0 ? t('downloading.rateLimitUnlimited') : `${preset} MB/s` }}
        </button>
      </div>
      <div class="rate-limit__schedule">
        <button
          type="button"
          class="rate-limit__schedule-toggle"
          role="switch"
          :aria-checked="rateLimitState.schedule_enabled"
          :aria-describedby="scheduleHintId"
          :disabled="rateLimitDisabled"
          data-testid="netdisk-rate-limit-schedule-switch"
          @click="toggleScheduleEnabled"
        >
          <span class="rate-limit__switch-track" aria-hidden="true">
            <span class="rate-limit__switch-thumb" />
          </span>
          <span>{{ t('downloading.rateLimitScheduleLabel') }}</span>
        </button>
        <span :id="scheduleHintId" class="rate-limit__schedule-hint">
          {{ t('downloading.rateLimitScheduleHint') }}
        </span>
      </div>
    </div>
  </section>
</template>

<style lang="scss" scoped>
.rate-limit {
  position: relative;
  isolation: isolate;
  inline-size: 100%;
  min-inline-size: 0;
  max-inline-size: 30rem;
  padding-block: 0.5rem 0.5625rem;
  padding-inline: 0.75rem;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, rgb(var(--v-theme-primary)) 26%, transparent);
  border-radius: 0.875rem;
  background:
    radial-gradient(120% 160% at 100% 0%, rgba(var(--v-theme-primary), 0.18), transparent 58%),
    linear-gradient(135deg, rgba(var(--v-theme-on-surface), 0.065), rgba(var(--v-theme-on-surface), 0.02));
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.07),
    0 12px 30px -24px rgba(0, 0, 0, 0.7);
  -webkit-backdrop-filter: blur(16px) saturate(125%);
  backdrop-filter: blur(16px) saturate(125%);
  transition:
    border-color 180ms ease,
    box-shadow 180ms ease;
}

.rate-limit.is-saved {
  border-color: color-mix(in srgb, rgb(var(--v-theme-success)) 36%, transparent);
}

.rate-limit__heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.25rem 0.625rem;
  margin-block-end: 0.375rem;
}

.rate-limit__title-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.375rem;
  min-inline-size: 0;
}

.rate-limit__glyph {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  inline-size: 1.375rem;
  block-size: 1.375rem;
  border: 1px solid var(--mp-primary-border);
  border-radius: 0.4375rem;
  background: var(--mp-primary-soft);
  color: var(--mp-primary-fg);
}

.rate-limit__title {
  color: var(--mp-fg);
  font-size: var(--mp-text-subbody);
  font-weight: 600;
  line-height: var(--mp-leading-tight);
  letter-spacing: -0.005em;
  cursor: pointer;
}

.rate-limit__badge {
  display: inline-flex;
  align-items: center;
  max-inline-size: 100%;
  padding-block: 0.125rem;
  padding-inline: 0.4rem;
  border: 1px solid var(--mp-warning-border);
  border-radius: 999px;
  background: var(--mp-warning-soft);
  color: var(--mp-warning-fg);
  font-size: var(--mp-text-caption);
  font-weight: 600;
  line-height: 1.25;
  white-space: nowrap;
}

.rate-limit__hint {
  color: color-mix(in srgb, rgb(var(--v-theme-on-surface)) 78%, transparent);
  font-size: var(--mp-text-caption);
  font-weight: 500;
  line-height: var(--mp-leading-tight);
  white-space: nowrap;
}

.rate-limit__body {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  min-inline-size: 0;
}

.rate-limit__control {
  display: flex;
  align-items: center;
  min-inline-size: 0;
  block-size: 2.25rem;
  padding: 0.1875rem;
  border: 1px solid color-mix(in srgb, rgb(var(--v-theme-on-surface)) 15%, transparent);
  border-radius: 0.75rem;
  background: color-mix(in srgb, rgb(var(--v-theme-background)) 38%, transparent);
  box-shadow: inset 0 1px 2px color-mix(in srgb, rgb(var(--v-theme-on-surface)) 10%, transparent);
  transition:
    border-color 180ms ease,
    box-shadow 180ms ease,
    background-color 180ms ease;
}

.rate-limit .rate-limit__control:focus-within {
  border-color: color-mix(in srgb, rgb(var(--v-theme-primary)) 72%, transparent);
  background: color-mix(in srgb, rgb(var(--v-theme-background)) 50%, transparent);
  box-shadow:
    0 0 0 3px rgba(var(--v-theme-primary), 0.16),
    inset 0 1px 2px rgba(0, 0, 0, 0.18);
}

.rate-limit.is-dirty .rate-limit__control:not(:focus-within) {
  border-color: color-mix(in srgb, rgb(var(--v-theme-primary)) 52%, transparent);
}

.rate-limit__input {
  flex: 1 1 auto;
  inline-size: 100%;
  min-inline-size: 0;
  padding-block: 0;
  padding-inline: 0.5rem 0.25rem;
  border: 0;
  outline: 0;
  background: transparent;
  color: rgb(var(--v-theme-on-surface));
  font: inherit;
  font-size: var(--mp-text-body);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  line-height: 1.2;
  appearance: textfield;
}

.rate-limit__input::-webkit-outer-spin-button,
.rate-limit__input::-webkit-inner-spin-button {
  margin: 0;
  -webkit-appearance: none;
}

.rate-limit__input::placeholder {
  color: color-mix(in srgb, rgb(var(--v-theme-on-surface)) 52%, transparent);
  font-weight: 500;
  opacity: 1;
}

.rate-limit__input:disabled {
  cursor: not-allowed;
}

.rate-limit__unit {
  flex: 0 0 auto;
  padding-inline: 0.125rem 0.5rem;
  color: color-mix(in srgb, rgb(var(--v-theme-on-surface)) 72%, transparent);
  font-size: var(--mp-text-caption);
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.01em;
  white-space: nowrap;
  user-select: none;
}

.rate-limit__apply {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  gap: 0.25rem;
  min-inline-size: 4.25rem;
  block-size: 1.875rem;
  padding-block: 0;
  padding-inline: 0.75rem;
  border: 0;
  border-radius: 0.5625rem;
  background: linear-gradient(135deg, rgb(var(--v-theme-primary)) 0%, #6d28d9 100%);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.22),
    0 5px 14px -7px rgba(var(--v-theme-primary), 0.9);
  color: rgb(var(--v-theme-on-primary));
  font: inherit;
  font-size: var(--mp-text-subbody);
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition:
    transform 140ms var(--mp-motion-ease-standard, ease),
    filter 180ms ease,
    box-shadow 180ms ease,
    background-color 180ms ease,
    color 180ms ease;
}

.rate-limit__apply.is-saved {
  background: var(--mp-success-soft);
  box-shadow:
    inset 0 0 0 1px var(--mp-success-border),
    0 0 0 3px color-mix(in srgb, rgb(var(--v-theme-success)) 12%, transparent);
  color: var(--mp-success-fg);
}

.rate-limit__apply:focus-visible {
  outline: 2px solid var(--mp-ring);
  outline-offset: 2px;
}

.rate-limit__apply:disabled {
  cursor: not-allowed;
  opacity: 0.64;
}

.rate-limit__apply:not(.is-saved):active:not(:disabled) {
  transform: translateY(1px) scale(0.985);
  filter: brightness(0.94);
}

.rate-limit__apply:not(.is-saved):hover:not(:disabled):not(:active) {
  filter: brightness(1.09) saturate(1.06);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.26),
    0 8px 18px -8px rgba(var(--v-theme-primary), 0.95);
}

.rate-limit__spinner {
  inline-size: 0.8125rem;
  block-size: 0.8125rem;
  border: 1.5px solid currentColor;
  border-inline-end-color: transparent;
  border-radius: 50%;
  animation: rate-limit-spin 0.7s linear infinite;
}

@keyframes rate-limit-spin {
  to {
    transform: rotate(360deg);
  }
}

.rate-limit__presets {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.25rem;
  min-inline-size: 0;
}

.rate-limit__quick {
  margin-inline-end: 0.125rem;
  color: color-mix(in srgb, rgb(var(--v-theme-on-surface)) 68%, transparent);
  font-size: var(--mp-text-caption);
  font-weight: 500;
  line-height: var(--mp-leading-tight);
  white-space: nowrap;
}

.rate-limit__preset {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-inline-size: 1.75rem;
  block-size: 1.625rem;
  padding-block: 0;
  padding-inline: 0.4375rem;
  border: 1px solid color-mix(in srgb, rgb(var(--v-theme-on-surface)) 12%, transparent);
  border-radius: 0.5rem;
  background: color-mix(in srgb, rgb(var(--v-theme-on-surface)) 5%, transparent);
  color: color-mix(in srgb, rgb(var(--v-theme-on-surface)) 82%, transparent);
  font: inherit;
  font-size: var(--mp-text-caption);
  font-variant-numeric: tabular-nums;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition:
    color 160ms ease,
    border-color 160ms ease,
    background-color 160ms ease,
    transform 120ms ease;
}

.rate-limit__preset.is-active {
  border-color: var(--mp-primary-border);
  background: var(--mp-primary-soft);
  color: var(--mp-primary-fg);
}

.rate-limit__preset:focus-visible {
  outline: 2px solid var(--mp-ring);
  outline-offset: 2px;
}

.rate-limit__preset:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.rate-limit__preset:hover:not(:disabled) {
  border-color: var(--mp-primary-border);
  background: var(--mp-primary-soft);
  color: var(--mp-primary-fg);
}

.rate-limit__preset:active:not(:disabled) {
  transform: scale(0.96);
}

.rate-limit__schedule {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.25rem 0.625rem;
  min-inline-size: 0;
  margin-block-start: 0.5rem;
  padding-block-start: 0.5rem;
  border-block-start: 1px solid color-mix(in srgb, rgb(var(--v-theme-on-surface)) 10%, transparent);
}

.rate-limit__schedule-toggle {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 0.375rem;
  padding: 0;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: color-mix(in srgb, rgb(var(--v-theme-on-surface)) 88%, transparent);
  font: inherit;
  font-size: var(--mp-text-caption);
  font-weight: 600;
  line-height: var(--mp-leading-tight);
  white-space: nowrap;
  cursor: pointer;
}

.rate-limit__schedule-toggle:focus-visible {
  outline: 2px solid var(--mp-ring);
  outline-offset: 2px;
}

.rate-limit__schedule-toggle:disabled {
  cursor: not-allowed;
  opacity: 0.64;
}

.rate-limit__switch-track {
  position: relative;
  flex: 0 0 auto;
  inline-size: 1.75rem;
  block-size: 1rem;
  border: 1px solid color-mix(in srgb, rgb(var(--v-theme-on-surface)) 18%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, rgb(var(--v-theme-on-surface)) 12%, transparent);
  transition:
    border-color 160ms ease,
    background-color 160ms ease;
}

.rate-limit__schedule-toggle[aria-checked='true'] .rate-limit__switch-track {
  border-color: color-mix(in srgb, rgb(var(--v-theme-primary)) 64%, transparent);
  background: rgb(var(--v-theme-primary));
}

.rate-limit__switch-thumb {
  position: absolute;
  inset-block-start: 0.125rem;
  inset-inline-start: 0.125rem;
  inline-size: 0.625rem;
  block-size: 0.625rem;
  border-radius: 50%;
  background: color-mix(in srgb, rgb(var(--v-theme-on-surface)) 72%, transparent);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.24);
  transition:
    transform 160ms ease,
    background-color 160ms ease;
}

.rate-limit__schedule-toggle[aria-checked='true'] .rate-limit__switch-thumb {
  background: rgb(var(--v-theme-on-primary));
  transform: translateX(0.75rem);
}

.rate-limit__schedule-hint {
  flex: 1 1 14rem;
  min-inline-size: 0;
  color: color-mix(in srgb, rgb(var(--v-theme-on-surface)) 64%, transparent);
  font-size: var(--mp-text-caption);
  font-weight: 500;
  line-height: 1.35;
}

@media (prefers-reduced-motion: reduce) {
  .rate-limit,
  .rate-limit__control,
  .rate-limit__apply,
  .rate-limit__preset,
  .rate-limit__switch-track,
  .rate-limit__switch-thumb {
    transition-duration: 0.01ms;
  }

  .rate-limit__spinner {
    animation-duration: 1.6s;
  }
}
</style>
