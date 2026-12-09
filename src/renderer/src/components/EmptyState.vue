<script setup lang="ts">
import { MonitorOff, Plus } from '@lucide/vue'
import type { LauncherState } from '../../../shared/api'
import StatusDot from './StatusDot.vue'
import LauncherActions from './launchers/LauncherActions.vue'

defineProps<{
  launchers: LauncherState[]
}>()

const emit = defineEmits<{
  start: [slug: string]
  stop: [slug: string]
  restart: [slug: string]
  logs: [slug: string]
  settings: []
  launch: []
}>()
</script>

<template>
  <section class="flex h-full flex-col items-center justify-center overflow-auto p-8">
    <div class="flex w-full max-w-lg flex-col items-center text-center">
      <MonitorOff
        class="size-10 text-muted-foreground"
        aria-hidden="true"
      />
      <h1 class="mt-4 text-lg font-semibold">
        No devtool running
      </h1>
      <p class="mt-1 text-muted-foreground">
        Devtools started on this machine show up here as tabs.
      </p>

      <ul
        v-if="launchers.length"
        class="mt-6 w-full divide-y divide-border overflow-hidden rounded-lg border border-border bg-card text-left"
      >
        <li
          v-for="launcher in launchers"
          :key="launcher.slug"
          class="flex items-center gap-3 px-4 py-3"
        >
          <StatusDot :status="launcher.status" />
          <div class="min-w-0 flex-1">
            <div class="truncate font-medium">
              {{ launcher.label }}
            </div>
            <div
              class="truncate text-xs text-muted-foreground"
              :title="launcher.message ?? undefined"
            >
              {{ launcher.message ?? launcher.hostLabel }}
            </div>
          </div>
          <LauncherActions
            :launcher="launcher"
            logs
            @start="emit('start', launcher.slug)"
            @stop="emit('stop', launcher.slug)"
            @restart="emit('restart', launcher.slug)"
            @logs="emit('logs', launcher.slug)"
          />
        </li>
      </ul>
      <p
        v-else
        class="mt-6 text-muted-foreground"
      >
        Add launchers to start your devtools from here.
      </p>

      <div class="mt-4 flex items-center gap-2">
        <button
          type="button"
          class="button button-secondary"
          @click="emit('launch')"
        >
          <Plus class="size-3.5" />
          New devtool
        </button>
        <button
          type="button"
          class="button button-ghost text-muted-foreground"
          @click="emit('settings')"
        >
          Open settings
        </button>
      </div>
    </div>
  </section>
</template>
