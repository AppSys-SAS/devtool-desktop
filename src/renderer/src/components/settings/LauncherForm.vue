<script setup lang="ts">
import { Trash2 } from '@lucide/vue'
import { computed, shallowRef, watch } from 'vue'
import type { ConfigProblem, LauncherDraft, LauncherPorts, LauncherState, LauncherType } from '../../../../shared/api'
import { DEFAULT_CONFIG_FOLDER, DEFAULT_PORTS } from '../../../../shared/devtool'
import { useDevtoolChoices } from '../../composables/useDevtoolChoices'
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
  /** Whether the launcher can be removed from the form. */
  removable?: boolean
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

const TYPES: { value: LauncherType, label: string }[] = [
  { value: 'devtool', label: 'Devtool' },
  { value: 'command', label: 'Command' }
]

const idPrefix = computed(() => `launcher-${draft.value.slug || 'new'}`)

const { versions, node, loading, versionChoices, nodeChoices, errors } = useDevtoolChoices({
  wsl: () => draft.value.wsl,
  enabled: () => draft.value.type === 'devtool',
  version: () => draft.value.version,
  node: () => draft.value.node
})

/** Whether the Node.js of a new launcher was chosen by hand, so that it is no longer filled in. */
const nodeChosen = shallowRef(false)

/**
 * Changes a text field of the launcher.
 * @param field The field.
 * @param value Its new text.
 */
function setText (field: 'slug' | 'name' | 'folder' | 'version' | 'configFolder' | 'node' | 'wsl', value: string): void {
  draft.value = { ...draft.value, [field]: value }
}

/**
 * Changes the type of the launcher, its fields of the other type being kept in the form.
 * @param type The type.
 */
function setType (type: LauncherType): void {
  draft.value = { ...draft.value, type }
}

/**
 * Changes the Node.js of the launcher, chosen by hand.
 * @param value The Node.js: a managed line, a path, or empty for the login shell.
 */
function chooseNode (value: string): void {
  nodeChosen.value = true
  setText('node', value)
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

watch(versions, read => {
  const newest = read?.available[0] ?? read?.installed[0]
  if (props.isNew && !draft.value.version && newest) {
    setText('version', newest)
  }
})

watch(node, read => {
  const newest = read?.managed[0]?.major
  if (props.isNew && !nodeChosen.value && !draft.value.node && newest !== undefined) {
    setText('node', String(newest))
  }
})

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
        v-if="removable !== false"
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
      <span class="text-muted-foreground">Runs</span>
      <div
        class="flex w-fit rounded-md border border-input p-0.5"
        role="radiogroup"
        aria-label="What the launcher runs"
      >
        <button
          v-for="type in TYPES"
          :key="type.value"
          type="button"
          role="radio"
          class="h-6 rounded-sm px-2.5 text-xs font-medium"
          :class="draft.type === type.value ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground'"
          :aria-checked="draft.type === type.value"
          :data-type="type.value"
          @click="setType(type.value)"
        >
          {{ type.label }}
        </button>
      </div>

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

      <template v-if="draft.type === 'devtool'">
        <label
          :for="`${idPrefix}-version`"
          class="text-muted-foreground"
        >Version</label>
        <select
          :id="`${idPrefix}-version`"
          :value="draft.version"
          class="field font-mono text-xs"
          @change="setText('version', ($event.target as HTMLSelectElement).value)"
        >
          <option
            v-if="!versionChoices.length"
            value=""
            disabled
          >
            {{ loading ? 'Reading the versions…' : 'No version found' }}
          </option>
          <option
            v-for="option in versionChoices"
            :key="option.value"
            :value="option.value"
          >
            {{ option.label }}
          </option>
        </select>

        <label
          :for="`${idPrefix}-config-folder`"
          class="text-muted-foreground"
        >Config folder</label>
        <input
          :id="`${idPrefix}-config-folder`"
          :value="draft.configFolder"
          class="field font-mono text-xs"
          :placeholder="DEFAULT_CONFIG_FOLDER"
          spellcheck="false"
          @input="setText('configFolder', ($event.target as HTMLInputElement).value)"
        >

        <label
          :for="`${idPrefix}-node`"
          class="text-muted-foreground"
        >Node.js</label>
        <select
          :id="`${idPrefix}-node`"
          :value="draft.node"
          class="field font-mono text-xs"
          @change="chooseNode(($event.target as HTMLSelectElement).value)"
        >
          <option :value="nodeChoices.login.value">
            {{ nodeChoices.login.label }}
          </option>
          <optgroup
            v-if="nodeChoices.managed.length"
            label="Installed by the application"
          >
            <option
              v-for="option in nodeChoices.managed"
              :key="option.value"
              :value="option.value"
            >
              {{ option.label }}
            </option>
          </optgroup>
          <optgroup
            v-if="nodeChoices.system.length"
            label="Found on the machine"
          >
            <option
              v-for="option in nodeChoices.system"
              :key="option.value"
              :value="option.value"
              :disabled="option.disabled"
            >
              {{ option.label }}
            </option>
          </optgroup>
        </select>

        <p
          v-if="errors.length"
          class="col-start-2 text-xs text-muted-foreground"
          data-choices-error
        >
          {{ errors.join(' ') }}
        </p>
      </template>

      <template v-else>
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
      </template>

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
            :placeholder="String(DEFAULT_PORTS[port.key])"
            title="Empty: the port of the devtool configuration, else its default"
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
