<script setup lang="ts">
import { Play, X } from '@lucide/vue'
import { computed, onMounted, shallowRef } from 'vue'
import { useLauncherSettings } from '../../composables/useLauncherSettings'
import LauncherForm from '../settings/LauncherForm.vue'

const emit = defineEmits<{
  close: []
  launched: [slug: string]
}>()

const { config, entries, saving, problems, load, add, freeSlug, save, problemsOf } = useLauncherSettings()

/** The entry of the launcher being created, null until the configuration is read. */
const entryId = shallowRef<number | null>(null)

const index = computed(() => entries.value.findIndex(entry => entry.id === entryId.value))
const entry = computed(() => entries.value[index.value] ?? null)
const otherProblems = computed(() => {
  const own = entry.value ? problemsOf(entry.value.draft.slug) : []
  return problems.value.filter(problem => !own.includes(problem))
})

/**
 * Reads the configuration, then adds a devtool launcher with a key no launcher has.
 * @returns Resolves once the form shows it.
 */
async function prepare (): Promise<void> {
  await load()
  entryId.value = add('devtool', freeSlug('devtool')).id
}

/**
 * Saves the configuration with the new launcher, then hands it over to be started.
 * @returns Resolves once saved or refused, the problems being shown.
 */
async function saveAndStart (): Promise<void> {
  const slug = entry.value?.draft.slug
  if (slug && await save()) {
    emit('launched', slug)
  }
}

onMounted(prepare)
</script>

<template>
  <section
    class="flex h-full min-h-0 flex-col"
    data-launch-panel
  >
    <header class="flex shrink-0 items-center gap-3 border-b border-border px-4 py-2.5">
      <h1 class="min-w-0 flex-1 text-sm font-semibold">
        New devtool
      </h1>
      <button
        type="button"
        class="button button-ghost button-icon"
        title="Close"
        aria-label="Close the new devtool"
        data-close-panel
        @click="emit('close')"
      >
        <X class="size-4" />
      </button>
    </header>

    <div class="min-h-0 flex-1 overflow-auto">
      <div class="mx-auto flex max-w-3xl flex-col gap-4 p-6">
        <p class="text-muted-foreground">
          The launcher is saved with the others in the settings. Its version of the devtool, and of Node.js when the
          application installs it, is installed on its first start.
        </p>

        <ul
          v-if="otherProblems.length"
          class="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-xs text-destructive"
          data-config-problems
        >
          <li
            v-for="problem in otherProblems"
            :key="`${problem.path}:${problem.message}`"
          >
            {{ problem.path ? `${problem.path}: ` : '' }}{{ problem.message }}
          </li>
        </ul>

        <template v-if="config?.editable && entry">
          <LauncherForm
            v-model="entries[index]!.draft"
            is-new
            :state="null"
            :problems="problemsOf(entry.draft.slug)"
            :show-wsl="config.platform === 'win32'"
            :removable="false"
          />
          <div class="flex items-center justify-end gap-2">
            <button
              type="button"
              class="button button-ghost"
              @click="emit('close')"
            >
              Cancel
            </button>
            <button
              type="button"
              class="button button-primary"
              :disabled="saving"
              data-save-start
              @click="saveAndStart"
            >
              <Play class="size-3.5" />
              Save and start
            </button>
          </div>
        </template>
        <p
          v-else-if="config"
          class="text-muted-foreground"
        >
          The configuration file cannot be read as YAML: fix it in an editor first.
        </p>
      </div>
    </div>
  </section>
</template>
