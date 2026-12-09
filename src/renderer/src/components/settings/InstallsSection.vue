<script setup lang="ts">
import { Trash2 } from '@lucide/vue'
import { computed, onMounted, shallowRef } from 'vue'
import type { HostInstalls, Install } from '../../../../shared/api'

const hosts = shallowRef<HostInstalls[]>([])
const removing = shallowRef<string | null>(null)
const failure = shallowRef<string | null>(null)

const shown = computed(() => hosts.value.filter(host => host.installs.length || host.error))
const showHosts = computed(() => shown.value.length > 1)

/**
 * Identifies a version of a machine.
 * @param host The machine.
 * @param install The version.
 * @returns Its key.
 */
function keyOf (host: HostInstalls, install: Install): string {
  return `${host.host}|${install.kind}|${install.version}`
}

/**
 * Names a version installed by the application.
 * @param install The version.
 * @returns Its label.
 */
function labelOf (install: Install): string {
  return install.kind === 'devtool' ? `Devtool ${install.version}` : `Node.js ${install.version}`
}

/**
 * Reads the versions installed again.
 * @returns Resolves once read, a failure being shown.
 */
async function load (): Promise<void> {
  try {
    hosts.value = await window.desktop.installs()
  } catch (error) {
    failure.value = error instanceof Error ? error.message : String(error)
  }
}

/**
 * Removes a version that no launcher uses, then reads the versions again.
 * @param host The machine.
 * @param install The version.
 * @returns Resolves once removed or refused, a refusal being shown.
 */
async function remove (host: HostInstalls, install: Install): Promise<void> {
  removing.value = keyOf(host, install)
  failure.value = null
  try {
    await window.desktop.removeInstall(host.host, install.kind, install.version)
  } catch (error) {
    failure.value = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(error)
  } finally {
    removing.value = null
    await load()
  }
}

onMounted(load)
</script>

<template>
  <section
    v-if="shown.length || failure"
    class="flex flex-col gap-2"
    data-installs
  >
    <div>
      <h2 class="text-base font-semibold">
        Installed versions
      </h2>
      <p class="mt-1 text-muted-foreground">
        Versions of the devtool and of Node.js that devtool launchers installed. Those no launcher uses can be removed;
        a launcher installs them again when it needs them.
      </p>
    </div>
    <div class="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
      <div
        v-for="host in shown"
        :key="host.host"
      >
        <p
          v-if="showHosts"
          class="bg-muted/50 px-4 py-1.5 text-xs font-medium text-muted-foreground"
        >
          {{ host.hostLabel }}
        </p>
        <p
          v-if="host.error"
          class="px-4 py-2.5 text-xs text-muted-foreground"
        >
          {{ host.error }}
        </p>
        <ul class="divide-y divide-border">
          <li
            v-for="install in host.installs"
            :key="keyOf(host, install)"
            class="flex items-center gap-3 px-4 py-2"
            :data-install="`${install.kind}:${install.version}`"
          >
            <span class="flex-1 font-mono text-xs">{{ labelOf(install) }}</span>
            <span
              v-if="install.usedBy.length"
              class="truncate text-xs text-muted-foreground"
            >Used by {{ install.usedBy.join(', ') }}</span>
            <button
              v-else
              type="button"
              class="button button-ghost h-7 px-2 text-xs text-muted-foreground"
              :disabled="removing !== null"
              :aria-label="`Remove ${labelOf(install)}`"
              @click="remove(host, install)"
            >
              <Trash2 class="size-3.5" />
              Remove
            </button>
          </li>
        </ul>
      </div>
    </div>
    <p
      v-if="failure"
      class="text-xs text-destructive"
      data-installs-failure
    >
      {{ failure }}
    </p>
  </section>
</template>
