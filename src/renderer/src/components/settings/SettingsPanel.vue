<script setup lang="ts">
import { FileText, Plus, X } from '@lucide/vue'
import { onMounted } from 'vue'
import type { LauncherState } from '../../../../shared/api'
import { useLauncherSettings } from '../../composables/useLauncherSettings'
import InstallsSection from './InstallsSection.vue'
import LauncherForm from './LauncherForm.vue'

const props = defineProps<{
  launchers: LauncherState[]
}>()

const emit = defineEmits<{
  close: []
  start: [slug: string]
  stop: [slug: string]
  restart: [slug: string]
  logs: [slug: string]
}>()

const { config, entries, dirty, saving, reads, fileProblems, load, add, remove, save, problemsOf, showProblem } = useLauncherSettings()

/**
 * Gives the state of a saved launcher.
 * @param slug The key of the launcher.
 * @param isNew Whether it is not saved yet.
 * @returns Its state, null when not saved or not valid.
 */
function stateOf (slug: string, isNew: boolean): LauncherState | null {
  return isNew ? null : props.launchers.find(launcher => launcher.slug === slug) ?? null
}

/**
 * Opens the configuration file in the editor of the system; Reload reads it again once edited.
 * @returns Resolves once opened, a failure being shown with the problems of the file.
 */
async function openFile (): Promise<void> {
  try {
    await window.desktop.openConfigFile()
  } catch (error) {
    showProblem(error instanceof Error ? error.message : String(error))
  }
}

onMounted(load)
</script>

<template>
  <section class="flex h-full min-h-0 flex-col">
    <header class="flex shrink-0 items-center gap-3 border-b border-border px-4 py-2.5">
      <div class="min-w-0 flex-1">
        <h1 class="text-sm font-semibold">
          Settings
        </h1>
        <p
          v-if="config"
          class="truncate font-mono text-xs text-muted-foreground"
          :title="config.file"
        >
          {{ config.file }}
        </p>
      </div>
      <button
        type="button"
        class="button button-ghost"
        @click="openFile"
      >
        <FileText class="size-3.5" />
        Open file
      </button>
      <button
        type="button"
        class="button button-ghost button-icon"
        title="Close"
        aria-label="Close the settings"
        data-close-panel
        @click="emit('close')"
      >
        <X class="size-4" />
      </button>
    </header>

    <div class="min-h-0 flex-1 overflow-auto">
      <div class="mx-auto flex max-w-3xl flex-col gap-4 p-6">
        <div>
          <h2 class="text-base font-semibold">
            Launchers
          </h2>
          <p class="mt-1 text-muted-foreground">
            A devtool launcher runs a version of the devtool that the application installs, on a configuration folder,
            with the Node.js you choose. A command launcher runs a command from its folder, through your login shell,
            with fnm when the folder pins a Node version. Ports are added as --server-port, --load-balancer-port and
            --dns-port.
          </p>
        </div>

        <ul
          v-if="fileProblems.length"
          class="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-xs text-destructive"
          data-config-problems
        >
          <li
            v-for="problem in fileProblems"
            :key="`${problem.path}:${problem.message}`"
          >
            {{ problem.path ? `${problem.path}: ` : '' }}{{ problem.message }}
          </li>
        </ul>

        <template v-if="config?.editable">
          <LauncherForm
            v-for="(entry, index) in entries"
            :key="entry.id"
            v-model="entries[index]!.draft"
            :is-new="entry.isNew"
            :state="stateOf(entry.draft.slug, entry.isNew)"
            :problems="problemsOf(entry.draft.slug)"
            :show-wsl="config.platform === 'win32'"
            @remove="remove(entry.id)"
            @start="emit('start', entry.draft.slug)"
            @stop="emit('stop', entry.draft.slug)"
            @restart="emit('restart', entry.draft.slug)"
            @logs="emit('logs', entry.draft.slug)"
          />

          <div class="flex items-center gap-2">
            <button
              type="button"
              class="button button-secondary"
              @click="add()"
            >
              <Plus class="size-3.5" />
              Add launcher
            </button>
            <span class="flex-1" />
            <button
              type="button"
              class="button button-ghost"
              title="Read the file again, dropping the changes of the form"
              :disabled="saving"
              @click="load"
            >
              Reload
            </button>
            <button
              type="button"
              class="button button-primary"
              :disabled="!dirty || saving"
              data-save
              @click="save"
            >
              Save
            </button>
          </div>
        </template>
        <div
          v-else-if="config"
          class="flex items-center gap-3 text-muted-foreground"
        >
          <p class="flex-1">
            The file cannot be read as YAML: fix it in an editor, then reload it.
          </p>
          <button
            type="button"
            class="button button-secondary"
            @click="load"
          >
            Reload
          </button>
        </div>

        <InstallsSection :refresh="reads" />
      </div>
    </div>
  </section>
</template>
