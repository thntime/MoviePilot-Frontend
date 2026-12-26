<script lang="ts" setup>
import { useI18n } from 'vue-i18n'

/**
 * 下载工作台的控制台底座。
 *
 * 任务概览、可选的全局限速和批量操作共用同一块表面、同一行基线；
 * 各下载器页签只负责往槽位里放自己的业务块，不再各自往工具条里塞控件。
 */
const props = defineProps<{
  activeCount: number
  pausedCount: number
}>()

const { t } = useI18n()
</script>

<template>
  <VCard
    class="download-deck"
    :class="{ 'download-deck--with-rate': Boolean($slots['rate-limit']) }"
    data-testid="downloading-control-deck"
    variant="flat"
  >
    <div class="download-deck__overview" data-testid="downloading-summary" aria-live="polite">
      <span class="download-deck__emblem" :class="{ 'is-idle': props.activeCount === 0 }" aria-hidden="true">
        <VIcon icon="mdi-download-network-outline" size="22" />
      </span>
      <div class="download-deck__summary">
        <span class="download-deck__label">{{ t('downloading.overviewTitle') }}</span>
        <div class="download-deck__metrics">
          <span
            class="download-deck__metric download-deck__metric--active"
            :class="{ 'is-zero': props.activeCount === 0 }"
          >
            <strong class="num">{{ props.activeCount }}</strong>
            <span>{{ t('downloading.stateDownloading') }}</span>
          </span>
          <span class="download-deck__metric-separator" aria-hidden="true">·</span>
          <span
            class="download-deck__metric download-deck__metric--paused"
            :class="{ 'is-zero': props.pausedCount === 0 }"
          >
            <strong class="num">{{ props.pausedCount }}</strong>
            <span>{{ t('downloading.statePaused') }}</span>
          </span>
        </div>
      </div>
    </div>

    <div v-if="$slots['rate-limit']" class="download-deck__rate">
      <slot name="rate-limit" />
    </div>

    <div class="download-deck__actions">
      <span class="download-deck__label">{{ t('downloading.bulkActions') }}</span>
      <div class="download-deck__actions-row">
        <slot name="actions" />
      </div>
    </div>
  </VCard>
</template>

<style lang="scss" scoped>
.download-deck {
  display: grid;
  align-items: start;
  column-gap: 1.25rem;
  row-gap: 0.875rem;
  margin-block-end: 1rem;
  padding: 0.875rem 1rem;
  border-color: var(--mp-border-subtle);
  --download-deck-heading-offset: 0px;
}

.download-deck:not(.download-deck--with-rate) {
  grid-template-columns: minmax(0, 1fr) auto;
}

.download-deck--with-rate {
  grid-template-columns: minmax(0, 1fr) minmax(21rem, 23rem) auto;
  --download-deck-heading-offset: 0.625rem;
}

.download-deck__overview {
  display: flex;
  align-items: center;
  min-inline-size: 0;
  gap: 0.75rem;
  padding-block-start: var(--download-deck-heading-offset);
}

.download-deck__emblem {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  inline-size: 2.75rem;
  block-size: 2.75rem;
  border: 1px solid var(--mp-info-border);
  border-radius: var(--app-control-radius);
  background: var(--mp-info-soft);
  color: var(--mp-info-fg);
}

.download-deck__emblem.is-idle {
  border-color: var(--mp-border-subtle);
  background: var(--mp-muted);
  color: var(--mp-muted-fg);
}

.download-deck__summary {
  min-inline-size: 0;
}

.download-deck__label {
  display: block;
  color: var(--mp-muted-fg);
  font-size: var(--mp-text-caption);
  font-weight: 600;
  line-height: var(--mp-leading-tight);
}

.download-deck__metrics {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  min-inline-size: 0;
  margin-block-start: 0.3rem;
  color: var(--mp-muted-fg);
  column-gap: 0.45rem;
  font-size: var(--mp-text-caption);
  line-height: var(--mp-leading-tight);
}

.download-deck__metric {
  display: inline-flex;
  align-items: baseline;
  min-inline-size: 0;
  gap: 0.25rem;
  white-space: nowrap;
}

.download-deck__metric strong {
  color: var(--mp-fg);
  font-size: var(--mp-text-page-title);
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  line-height: 1;
}

.download-deck__metric--active:not(.is-zero) strong {
  color: var(--mp-info-fg);
}

.download-deck__metric--paused:not(.is-zero) strong {
  color: var(--mp-warning-fg);
}

.download-deck__metric.is-zero strong {
  color: var(--mp-muted-fg);
  font-weight: 600;
}

.download-deck__metric-separator {
  color: var(--mp-faint);
}

.download-deck__rate,
.download-deck__actions {
  align-self: stretch;
  min-inline-size: 0;
  padding-inline-start: 1.25rem;
  border-inline-start: 1px solid var(--mp-border-subtle);
}

.download-deck__actions {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.4rem;
  padding-block-start: var(--download-deck-heading-offset);
}

.download-deck__actions-row {
  display: flex;
  min-inline-size: 0;
  justify-content: flex-start;
}

@container (max-width: 920px) {
  .download-deck--with-rate,
  .download-deck:not(.download-deck--with-rate) {
    grid-template-columns: minmax(0, 1fr) auto;
  }

  .download-deck--with-rate .download-deck__actions,
  .download-deck:not(.download-deck--with-rate) .download-deck__actions {
    grid-column: 2;
    grid-row: 1;
  }

  .download-deck--with-rate .download-deck__rate {
    grid-column: 1 / -1;
    grid-row: 2;
    padding-inline-start: 0;
    padding-block-start: 0.875rem;
    border-inline-start: 0;
    border-block-start: 1px solid var(--mp-border-subtle);
  }
}

@container (max-width: 640px) {
  .download-deck,
  .download-deck--with-rate {
    grid-template-columns: minmax(0, 1fr);
    align-items: stretch;
    gap: 0.875rem;
    padding: 0.75rem 0.875rem;
    --download-deck-heading-offset: 0px;
  }

  .download-deck__actions,
  .download-deck--with-rate .download-deck__actions {
    grid-column: 1;
    grid-row: auto;
    padding-inline-start: 0;
    border-inline-start: 0;
  }

  .download-deck__actions-row {
    inline-size: 100%;
  }
}
</style>
