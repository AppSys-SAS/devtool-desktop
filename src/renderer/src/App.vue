<script setup lang="ts">
import { computed } from 'vue'
import EmptyState from './components/EmptyState.vue'
import TabPlaceholder from './components/TabPlaceholder.vue'
import LogsPanel from './components/logs/LogsPanel.vue'
import SettingsPanel from './components/settings/SettingsPanel.vue'
import TabStrip from './components/tabs/TabStrip.vue'
import { useDesktopState } from './composables/useDesktopState'

const state = useDesktopState()
const desktop = window.desktop

const selectedTab = computed(() => state.value?.tabs.find(tab => tab.key === state.value?.selected) ?? null)
const logsLauncher = computed(() => {
  const panel = state.value?.panel
  return panel?.kind === 'logs' ? state.value?.launchers.find(launcher => launcher.slug === panel.slug) ?? null : null
})
const settingsOpen = computed(() => state.value?.panel?.kind === 'settings')

/**
 * Opens the settings, or closes them when open.
 */
function toggleSettings (): void {
  void (settingsOpen.value ? desktop.closePanel() : desktop.openPanel({ kind: 'settings' }))
}
</script>

<template>
  <div
    v-if="state"
    class="flex h-full flex-col"
  >
    <TabStrip
      :tabs="state.tabs"
      :selected="state.selected"
      :title-bar="state.titleBar"
      :settings-open="settingsOpen"
      :chrome="state.chrome"
      :navigation="state.navigation"
      :update="state.update"
      @select="key => desktop.selectTab(key)"
      @update="offered => desktop.applyUpdate(offered)"
      @navigate="step => desktop.navigate(step)"
      @menu="(key, x, y) => desktop.showTabMenu(key, x, y)"
      @settings="toggleSettings"
    />
    <main class="min-h-0 flex-1">
      <SettingsPanel
        v-if="settingsOpen"
        :launchers="state.launchers"
        @close="desktop.closePanel()"
        @start="slug => desktop.startLauncher(slug)"
        @stop="slug => desktop.stopLauncher(slug)"
        @restart="slug => desktop.restartLauncher(slug)"
        @logs="slug => desktop.openPanel({ kind: 'logs', slug })"
      />
      <LogsPanel
        v-else-if="logsLauncher"
        :launcher="logsLauncher"
        @close="desktop.closePanel()"
        @start="desktop.startLauncher(logsLauncher.slug)"
        @stop="desktop.stopLauncher(logsLauncher.slug)"
        @restart="desktop.restartLauncher(logsLauncher.slug)"
      />
      <EmptyState
        v-else-if="!state.tabs.length"
        :launchers="state.launchers"
        @start="slug => desktop.startLauncher(slug)"
        @stop="slug => desktop.stopLauncher(slug)"
        @restart="slug => desktop.restartLauncher(slug)"
        @logs="slug => desktop.openPanel({ kind: 'logs', slug })"
        @settings="desktop.openPanel({ kind: 'settings' })"
      />
      <TabPlaceholder
        v-else-if="selectedTab && !selectedTab.pageShown"
        :tab="selectedTab"
        @reload="desktop.reloadTab(selectedTab.key)"
      />
    </main>
  </div>
</template>
