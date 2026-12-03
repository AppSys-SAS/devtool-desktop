<script setup lang="ts">
import { Settings } from '@lucide/vue'
import { computed } from 'vue'
import type { TabState, TitleBarLayout } from '../../../../shared/api'
import TabItem from './TabItem.vue'

const props = defineProps<{
  tabs: TabState[]
  selected: string | null
  titleBar: TitleBarLayout
  settingsOpen: boolean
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
</script>

<template>
  <header
    class="drag flex shrink-0 items-center gap-1 border-b border-border bg-strip"
    :style="padding"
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
