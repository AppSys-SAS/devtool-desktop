<script setup lang="ts">
import { ArrowLeft, ArrowRight, Plus, RotateCw, Settings } from '@lucide/vue'
import { computed, onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'
import type { ChromeColors, TabNavigation, TabState, TitleBarLayout, UpdateState } from '../../../../shared/api'
import TabItem from './TabItem.vue'
import UpdateButton from './UpdateButton.vue'

const props = defineProps<{
  tabs: TabState[]
  selected: string | null
  titleBar: TitleBarLayout
  settingsOpen: boolean
  launchOpen: boolean
  chrome: ChromeColors | null
  navigation: TabNavigation
  update: UpdateState
}>()

const emit = defineEmits<{
  select: [key: string]
  menu: [key: string, x: number, y: number]
  settings: []
  launch: []
  navigate: [step: -1 | 1]
  reload: [key: string]
  update: [offered: 'ready' | 'manual']
}>()

const tabList = useTemplateRef<HTMLElement>('tabList')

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

/**
 * Scrolls the tab list so that the selected tab is in view: on mount, when the list is resized, and when the selection
 * or the tabs change.
 */
function revealSelected (): void {
  const key = props.selected
  if (key) {
    tabList.value?.querySelector(`[data-tab="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
}

/**
 * Scrolls the tab list sideways with a vertical wheel, when the tabs do not fit.
 * @param event The wheel event.
 */
function onWheel (event: WheelEvent): void {
  const list = tabList.value
  if (!list || list.scrollWidth <= list.clientWidth || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) {
    return
  }
  list.scrollLeft += event.deltaY
  event.preventDefault()
}

const resizes = new ResizeObserver(revealSelected)

onMounted(() => {
  if (tabList.value) {
    resizes.observe(tabList.value)
  }
})
onBeforeUnmount(() => resizes.disconnect())
watch([() => props.selected, () => props.tabs.length], revealSelected, { flush: 'post' })
</script>

<template>
  <header
    class="drag flex shrink-0 items-center gap-1 border-b border-border bg-strip text-foreground transition-colors"
    :style="[padding, colors]"
  >
    <button
      type="button"
      class="no-drag button button-ghost button-icon size-7 text-muted-foreground"
      title="Reload"
      aria-label="Reload"
      :disabled="!selected"
      @click="selected && emit('reload', selected)"
    >
      <RotateCw class="size-4" />
    </button>
    <button
      type="button"
      class="no-drag button button-ghost button-icon size-7 text-muted-foreground"
      title="Back"
      aria-label="Back"
      :disabled="!navigation.back"
      @click="emit('navigate', -1)"
    >
      <ArrowLeft class="size-4" />
    </button>
    <button
      type="button"
      class="no-drag button button-ghost button-icon size-7 text-muted-foreground"
      title="Forward"
      aria-label="Forward"
      :disabled="!navigation.forward"
      @click="emit('navigate', 1)"
    >
      <ArrowRight class="size-4" />
    </button>
    <nav
      ref="tabList"
      class="flex min-w-0 flex-1 items-center gap-1 self-stretch overflow-x-auto px-0.5 [scrollbar-width:none]"
      role="tablist"
      aria-label="Devtools"
      @wheel="onWheel"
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
      :class="{ 'bg-accent text-foreground': launchOpen }"
      title="New devtool"
      aria-label="New devtool"
      data-launch
      @click="emit('launch')"
    >
      <Plus class="size-4" />
    </button>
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
    <UpdateButton
      v-if="update.kind !== 'none'"
      :update="update"
      @apply="offered => emit('update', offered)"
    />
  </header>
</template>
