<script setup lang="ts">
import { Trash2 } from '@lucide/vue'
import { computed } from 'vue'
import type { ConfigProblem, LauncherDraft, LauncherPorts, LauncherState } from '../../../../shared/api'
import StatusDot from '../StatusDot.vue'
import LauncherActions from '../launchers/LauncherActions.vue'
import ArgumentsField from './ArgumentsField.vue'
import EnvField from './EnvField.vue'

const draft = defineModel<LauncherDraft>({ required: true })

const props = defineProps<{
  /** Whether the launcher is not saved yet, its key being editable. */
  isNew: boolean
  /** The state of the saved launcher, null when not saved or not valid. */
  state: LauncherState | null
  problems: ConfigProblem[]
  showWsl: boolean
}>()

const emit = defineEmits<{
  remove: []
  start: []
  stop: []
  restart: []
  logs: []
}>()

const PORTS: { key: keyof LauncherPorts, label: string }[] = [
  { key: 'server', label: 'Server' },
  { key: 'loadBalancer', label: 'Load balancer' },
  { key: 'dns', label: 'DNS' }
]

const idPrefix = computed(() => `launcher-${draft.value.slug || 'new'}`)

/**
 * Changes a text field of the launcher.
 * @param field The field.
 * @param value Its new text.
 */
function setText (field: 'slug' | 'name' | 'folder' | 'wsl', value: string): void {
  draft.value = { ...draft.value, [field]: value }
}

/**
 * Changes a port of the launcher, an empty field removing it.
 * @param key The port.
 * @param value The text of its field.
 */
function setPort (key: keyof LauncherPorts, value: string): void {
  const ports = { ...draft.value.ports }
  if (value.trim() === '') {
    delete ports[key]
  } else {
    ports[key] = Number(value)
  }
  draft.value = { ...draft.value, ports }
}

const title = computed(() => draft.value.name.trim() || draft.value.slug || 'New launcher')
const shownProblems = computed(() => props.problems.map(problem => `${problem.path.split('.').slice(2).join('.') || 'launcher'}: ${problem.message}`))
</script>

<template>
  <article
    class="rounded-lg border border-border bg-card"
    :data-launcher="draft.slug"
  >
    <header class="flex items-center gap-3 border-b border-border px-4 py-2.5">
      <StatusDot
        v-if="state"
        :status="state.status"
      />
      <h2 class="min-w-0 flex-1 truncate font-semibold">
        {{ title }}
      </h2>
      <LauncherActions
        v-if="state"
        :launcher="state"
        logs
        @start="emit('start')"
        @stop="emit('stop')"
        @restart="emit('restart')"
        @logs="emit('logs')"
      />
      <button
        type="button"
        class="button button-ghost button-icon text-muted-foreground"
        title="Remove the launcher"
        :aria-label="`Remove ${title}`"
        @click="emit('remove')"
      >
        <Trash2 class="size-4" />
      </button>
    </header>

    <div class="grid grid-cols-[8rem_minmax(0,1fr)] items-center gap-x-4 gap-y-3 px-4 py-3">
      <label
        :for="`${idPrefix}-slug`"
        class="text-muted-foreground"
      >Key</label>
      <input
        :id="`${idPrefix}-slug`"
        :value="draft.slug"
        class="field font-mono text-xs"
        :readonly="!isNew"
        :class="{ 'text-muted-foreground': !isNew }"
        placeholder="adt"
        spellcheck="false"
        @input="setText('slug', ($event.target as HTMLInputElement).value)"
      >

      <label
        :for="`${idPrefix}-name`"
        class="text-muted-foreground"
      >Name</label>
      <input
        :id="`${idPrefix}-name`"
        :value="draft.name"
        class="field"
        placeholder="Shown instead of the key"
        @input="setText('name', ($event.target as HTMLInputElement).value)"
      >

      <label
        :for="`${idPrefix}-folder`"
        class="text-muted-foreground"
      >Folder</label>
      <input
        :id="`${idPrefix}-folder`"
        :value="draft.folder"
        class="field font-mono text-xs"
        placeholder="~/projects/project"
        spellcheck="false"
        @input="setText('folder', ($event.target as HTMLInputElement).value)"
      >

      <label
        :for="`${idPrefix}-command`"
        class="self-start pt-1 text-muted-foreground"
      >Command</label>
      <ArgumentsField
        :id="`${idPrefix}-command`"
        :model-value="draft.command"
        @update:model-value="command => draft = { ...draft, command }"
      />

      <span class="text-muted-foreground">Ports</span>
      <div class="flex flex-wrap items-center gap-3">
        <label
          v-for="port in PORTS"
          :key="port.key"
          class="flex items-center gap-1.5 text-xs text-muted-foreground"
        >
          {{ port.label }}
          <input
            :value="draft.ports[port.key] ?? ''"
            type="number"
            min="1"
            max="65535"
            class="field h-7 w-24 font-mono text-xs"
            @input="setPort(port.key, ($event.target as HTMLInputElement).value)"
          >
        </label>
      </div>

      <span class="self-start pt-1.5 text-muted-foreground">Environment</span>
      <EnvField
        :model-value="draft.env"
        @update:model-value="env => draft = { ...draft, env }"
      />

      <template v-if="showWsl || draft.wsl">
        <label
          :for="`${idPrefix}-wsl`"
          class="text-muted-foreground"
        >WSL distribution</label>
        <input
          :id="`${idPrefix}-wsl`"
          :value="draft.wsl"
          class="field font-mono text-xs"
          placeholder="Ubuntu"
          spellcheck="false"
          @input="setText('wsl', ($event.target as HTMLInputElement).value)"
        >
      </template>
    </div>

    <ul
      v-if="shownProblems.length"
      class="border-t border-border px-4 py-2.5 text-xs text-destructive"
    >
      <li
        v-for="problem in shownProblems"
        :key="problem"
      >
        {{ problem }}
      </li>
    </ul>
  </article>
</template>
