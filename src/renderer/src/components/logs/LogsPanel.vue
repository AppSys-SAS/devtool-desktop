<script setup lang="ts">
import { X } from '@lucide/vue'
import type { LauncherState } from '../../../../shared/api'
import StatusDot from '../StatusDot.vue'
import LauncherActions from '../launchers/LauncherActions.vue'
import LogTerminal from './LogTerminal.vue'

defineProps<{
  launcher: LauncherState
}>()

const emit = defineEmits<{
  start: []
  stop: []
  restart: []
  close: []
}>()
</script>

<template>
  <section class="flex h-full min-h-0 flex-col">
    <header class="flex shrink-0 items-center gap-3 border-b border-border px-4 py-2.5">
      <StatusDot :status="launcher.status" />
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-sm font-semibold">
          Logs of {{ launcher.label }}
        </h1>
        <p
          v-if="launcher.message"
          class="truncate text-xs text-muted-foreground"
          :title="launcher.message"
        >
          {{ launcher.message }}
        </p>
      </div>
      <LauncherActions
        :launcher="launcher"
        @start="emit('start')"
        @stop="emit('stop')"
        @restart="emit('restart')"
      />
      <button
        type="button"
        class="button button-ghost button-icon"
        title="Close"
        aria-label="Close the logs"
        data-close-panel
        @click="emit('close')"
      >
        <X class="size-4" />
      </button>
    </header>
    <div class="min-h-0 flex-1 bg-terminal">
      <LogTerminal :slug="launcher.slug" />
    </div>
  </section>
</template>
