<script setup lang="ts">
import { Download } from '@lucide/vue'
import { computed } from 'vue'
import type { UpdateState } from '../../../../shared/api'

/** An update found. */
type FoundUpdate = Exclude<UpdateState, { kind: 'none' }>

/** The label of the button for each stage of an update, from its version. */
const LABELS: Record<FoundUpdate['kind'], (version: string) => string> = {
  downloading: version => `Downloading ${version}…`,
  ready: version => `Restart to update to ${version}`,
  manual: version => `Download ${version}`
}

const props = defineProps<{
  update: FoundUpdate
}>()

const emit = defineEmits<{
  apply: [offered: 'ready' | 'manual']
}>()

const label = computed(() => LABELS[props.update.kind](props.update.version))

/**
 * Asks to do what the button offers, nothing while the version downloads.
 */
function apply (): void {
  const { kind } = props.update
  if (kind !== 'downloading') {
    emit('apply', kind)
  }
}
</script>

<template>
  <button
    type="button"
    class="no-drag button button-ghost button-icon size-7"
    :class="update.kind === 'downloading' ? 'text-muted-foreground' : 'text-valid'"
    :title="label"
    :aria-label="label"
    :disabled="update.kind === 'downloading'"
    :data-update="update.kind"
    @click="apply"
  >
    <Download class="size-4" />
  </button>
</template>
