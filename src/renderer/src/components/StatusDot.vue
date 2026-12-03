<script setup lang="ts">
import { computed } from 'vue'
import type { LauncherStatus, TabStatus } from '../../../shared/api'

const props = defineProps<{
  status: TabStatus | LauncherStatus
}>()

const LABELS: Record<TabStatus | LauncherStatus, string> = {
  live: 'Running',
  running: 'Running',
  starting: 'Starting',
  stopping: 'Stopping',
  unreachable: 'Not answering',
  stopped: 'Stopped',
  unavailable: 'Not available here'
}

const color = computed(() => {
  switch (props.status) {
    case 'live':
    case 'running':
      return 'bg-valid'
    case 'starting':
    case 'stopping':
      return 'bg-warning animate-pulse'
    case 'unreachable':
      return 'bg-destructive'
    default:
      return 'bg-muted-foreground/50'
  }
})
</script>

<template>
  <span
    class="inline-block size-2 shrink-0 rounded-full ring-1 ring-dot-ring"
    :class="color"
    :title="LABELS[status]"
    role="img"
    :aria-label="LABELS[status]"
  />
</template>
