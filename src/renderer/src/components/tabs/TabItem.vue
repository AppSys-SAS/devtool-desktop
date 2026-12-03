<script setup lang="ts">
import { Box, TriangleAlert } from '@lucide/vue'
import { computed } from 'vue'
import type { TabState } from '../../../../shared/api'
import StatusDot from '../StatusDot.vue'

const props = defineProps<{
  tab: TabState
  selected: boolean
  showHost: boolean
}>()

const tooltip = computed(() => {
  const { displayName, version, uiUrl, fallback } = props.tab
  const lines = [`${displayName} ${version}`, uiUrl]
  if (fallback) {
    lines.push(`Shown from this machine: ${fallback}`)
  }
  return lines.join('\n')
})

const emit = defineEmits<{
  select: []
  menu: [x: number, y: number]
}>()

/**
 * Asks for the context menu of the tab where the pointer is.
 * @param event The context menu event.
 */
function onContextMenu (event: MouseEvent): void {
  event.preventDefault()
  emit('menu', event.clientX, event.clientY)
}
</script>

<template>
  <button
    type="button"
    role="tab"
    class="no-drag group flex h-7 max-w-56 min-w-0 shrink cursor-default items-center gap-2 rounded-md px-2.5 text-[13px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring"
    :class="selected ? 'bg-card text-foreground shadow-sm ring-1 ring-border dark:bg-accent' : 'text-muted-foreground hover:bg-accent hover:text-foreground'"
    :aria-selected="selected"
    :title="tooltip"
    :data-tab="tab.key"
    @click="emit('select')"
    @contextmenu="onContextMenu"
  >
    <img
      v-if="tab.icon"
      :src="tab.icon"
      alt=""
      class="size-4 shrink-0 rounded-[3px]"
      draggable="false"
    >
    <Box
      v-else
      class="size-4 shrink-0"
      aria-hidden="true"
    />
    <span class="min-w-0 truncate font-medium">{{ tab.displayName }}</span>
    <span
      v-if="showHost"
      class="shrink-0 rounded-sm bg-muted px-1 text-[11px] text-muted-foreground"
    >{{ tab.hostLabel }}</span>
    <TriangleAlert
      v-if="tab.fallback"
      class="size-3.5 shrink-0 text-muted-foreground"
      role="img"
      aria-label="Shown from this machine"
    />
    <StatusDot :status="tab.status" />
  </button>
</template>
