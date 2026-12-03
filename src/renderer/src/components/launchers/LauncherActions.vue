<script setup lang="ts">
import { Play, RotateCw, ScrollText, Square } from '@lucide/vue'
import { computed } from 'vue'
import type { LauncherState } from '../../../../shared/api'

const props = defineProps<{
  launcher: LauncherState
  /** Whether to show the button of the logs. */
  logs?: boolean
}>()

const emit = defineEmits<{
  start: []
  stop: []
  restart: []
  logs: []
}>()

const running = computed(() => props.launcher.status === 'running' || props.launcher.status === 'starting')
const busy = computed(() => props.launcher.status === 'starting' || props.launcher.status === 'stopping')
const unavailable = computed(() => props.launcher.status === 'unavailable')
</script>

<template>
  <div class="flex items-center gap-1.5">
    <button
      v-if="!running"
      type="button"
      class="button button-primary"
      :disabled="busy || unavailable"
      :data-start="launcher.slug"
      @click="emit('start')"
    >
      <Play class="size-3.5" />
      Start
    </button>
    <template v-else>
      <button
        type="button"
        class="button button-secondary"
        :disabled="busy"
        :data-restart="launcher.slug"
        @click="emit('restart')"
      >
        <RotateCw class="size-3.5" />
        Restart
      </button>
      <button
        type="button"
        class="button button-secondary"
        :disabled="launcher.status === 'stopping'"
        :data-stop="launcher.slug"
        @click="emit('stop')"
      >
        <Square class="size-3.5" />
        Stop
      </button>
    </template>
    <button
      v-if="logs"
      type="button"
      class="button button-ghost"
      :disabled="unavailable"
      :data-logs="launcher.slug"
      @click="emit('logs')"
    >
      <ScrollText class="size-3.5" />
      Logs
    </button>
  </div>
</template>
