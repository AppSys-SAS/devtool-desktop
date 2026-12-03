<script setup lang="ts">
import { FitAddon } from '@xterm/addon-fit'
import { type ITheme, Terminal } from '@xterm/xterm'
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'

const props = defineProps<{
  slug: string
}>()

const THEMES: Record<'light' | 'dark', ITheme> = {
  light: { background: '#ffffff', foreground: '#0a0a0a', cursor: '#ffffff', selectionBackground: '#d4d4d4' },
  dark: { background: '#171717', foreground: '#fafafa', cursor: '#171717', selectionBackground: '#404040' }
}

const container = useTemplateRef<HTMLDivElement>('container')
const darkScheme = window.matchMedia('(prefers-color-scheme: dark)')
const terminal = new Terminal({
  convertEol: true,
  disableStdin: true,
  cursorBlink: false,
  scrollback: 10_000,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
  fontSize: 12,
  theme: darkScheme.matches ? THEMES.dark : THEMES.light
})
const fit = new FitAddon()
terminal.loadAddon(fit)
let stopLogs: (() => void) | null = null
let resizeObserver: ResizeObserver | null = null

/**
 * Follows the colors of the system appearance.
 * @param event The change of the color scheme.
 */
function onScheme (event: MediaQueryListEvent): void {
  terminal.options.theme = event.matches ? THEMES.dark : THEMES.light
}

/**
 * Follows the log of a launcher, clearing what was shown.
 * @param slug The launcher.
 */
function follow (slug: string): void {
  terminal.reset()
  void window.desktop.followLogs(slug)
}

onMounted(() => {
  const element = container.value
  if (!element) {
    return
  }
  terminal.open(element)
  fit.fit()
  resizeObserver = new ResizeObserver(() => fit.fit())
  resizeObserver.observe(element)
  darkScheme.addEventListener('change', onScheme)
  stopLogs = window.desktop.onLogs(chunk => {
    if (chunk.slug !== props.slug) {
      return
    }
    if (chunk.reset) {
      terminal.reset()
    }
    if (chunk.text) {
      terminal.write(chunk.text)
    }
  })
  follow(props.slug)
})

watch(() => props.slug, follow)

onBeforeUnmount(() => {
  stopLogs?.()
  resizeObserver?.disconnect()
  darkScheme.removeEventListener('change', onScheme)
  void window.desktop.stopLogs()
  terminal.dispose()
})
</script>

<template>
  <div
    ref="container"
    class="log-terminal h-full min-h-0 w-full"
    data-logs-output
  />
</template>

<style scoped>
.log-terminal :deep(.xterm) {
  height: 100%;
  padding: 8px 0 8px 12px;
}

.log-terminal :deep(.xterm-viewport) {
  background-color: transparent;
}
</style>
