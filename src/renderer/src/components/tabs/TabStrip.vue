<script setup lang="ts">
import { Settings } from '@lucide/vue'
import { computed } from 'vue'
import type { ChromeColors, TabState, TitleBarLayout } from '../../../../shared/api'
import TabItem from './TabItem.vue'

const props = defineProps<{
  tabs: TabState[]
  selected: string | null
  titleBar: TitleBarLayout
  settingsOpen: boolean
  chrome: ChromeColors | null
}>()

const emit = defineEmits<{
  select: [key: string]
  menu: [key: string, x: number, y: number]
  settings: []
}>()

const showHosts = computed(() => new Set(props.tabs.map(tab => tab.host)).size > 1)

const padding = computed(() => ({
  height: `${props.titleBar.height}px`,
  paddingLeft: `${props.titleBar.insetLeft || 8}px`,
  paddingRight: `${props.titleBar.insetRight + 6}px`
}))

const colors = computed(() => {
  const chrome = props.chrome
  return chrome
    ? {
        '--strip': chrome.background,
        '--foreground': chrome.foreground,
        '--muted-foreground': chrome.mutedForeground,
        '--accent': chrome.hover,
        '--muted': chrome.border,
        '--tab-active': chrome.selected,
        '--border': chrome.border,
        '--dot-ring': chrome.border,
        '--ring': chrome.ring
      }
    : {}
})
</script>

<template>
  <header
    class="drag flex shrink-0 items-center gap-1 border-b border-border bg-strip text-foreground transition-colors"
    :style="[padding, colors]"
  >
    <nav
      class="flex min-w-0 flex-1 items-center gap-1 overflow-hidden"
      role="tablist"
      aria-label="Devtools"
    >
      <TabItem
        v-for="tab in tabs"
        :key="tab.key"
        :tab="tab"
        :selected="tab.key === selected"
        :show-host="showHosts"
        @select="emit('select', tab.key)"
        @menu="(x, y) => emit('menu', tab.key, x, y)"
      />
    </nav>
    <button
      type="button"
      class="no-drag button button-ghost button-icon size-7 text-muted-foreground"
      :class="{ 'bg-accent text-foreground': settingsOpen }"
      title="Settings"
      aria-label="Settings"
      @click="emit('settings')"
    >
      <Settings class="size-4" />
    </button>
  </header>
</template>
