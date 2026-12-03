<script setup lang="ts">
import { LoaderCircle, RotateCw, TriangleAlert, Unplug } from '@lucide/vue'
import { computed } from 'vue'
import type { TabState } from '../../../shared/api'

const props = defineProps<{
  tab: TabState
}>()

const emit = defineEmits<{
  reload: []
}>()

const message = computed(() => {
  if (props.tab.status === 'unreachable') {
    return 'The devtool does not answer.'
  }
  return props.tab.pageError ?? 'Waiting for its interface to answer.'
})
</script>

<template>
  <section class="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
    <Unplug
      v-if="tab.status === 'unreachable'"
      class="size-8 text-muted-foreground"
      aria-hidden="true"
    />
    <TriangleAlert
      v-else-if="tab.pageError"
      class="size-8 text-muted-foreground"
      aria-hidden="true"
    />
    <LoaderCircle
      v-else
      class="size-8 animate-spin text-muted-foreground"
      aria-hidden="true"
    />
    <div>
      <h1 class="text-base font-semibold">
        {{ tab.displayName }}
      </h1>
      <p
        class="mt-1 max-w-prose text-muted-foreground"
        role="status"
      >
        {{ message }}
      </p>
    </div>
    <button
      type="button"
      class="button button-secondary"
      @click="emit('reload')"
    >
      <RotateCw class="size-3.5" />
      Reload
    </button>
  </section>
</template>
