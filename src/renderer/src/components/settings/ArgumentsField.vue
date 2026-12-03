<script setup lang="ts">
import { Plus, X } from '@lucide/vue'

const args = defineModel<string[]>({ required: true })

defineProps<{
  id: string
}>()

/**
 * Changes one argument.
 * @param index Its position.
 * @param value Its new text.
 */
function setArgument (index: number, value: string): void {
  args.value = args.value.map((arg, position) => position === index ? value : arg)
}

/**
 * Removes one argument.
 * @param index Its position.
 */
function removeArgument (index: number): void {
  args.value = args.value.filter((_, position) => position !== index)
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-1.5">
    <div
      v-for="(arg, index) in args"
      :key="index"
      class="flex items-center rounded-md border border-input bg-card focus-within:ring-2 focus-within:ring-ring"
    >
      <input
        :id="index === 0 ? id : undefined"
        :value="arg"
        class="h-7 w-28 min-w-0 bg-transparent px-2 font-mono text-xs outline-none"
        :placeholder="index === 0 ? 'program' : 'argument'"
        :aria-label="index === 0 ? 'Program' : `Argument ${index}`"
        spellcheck="false"
        @input="setArgument(index, ($event.target as HTMLInputElement).value)"
      >
      <button
        type="button"
        class="flex size-7 shrink-0 items-center justify-center rounded-r-md text-muted-foreground hover:bg-accent hover:text-foreground"
        :aria-label="`Remove ${arg || 'the argument'}`"
        @click="removeArgument(index)"
      >
        <X class="size-3" />
      </button>
    </div>
    <button
      type="button"
      class="button button-ghost h-7 px-2 text-xs text-muted-foreground"
      @click="args = [...args, '']"
    >
      <Plus class="size-3" />
      {{ args.length ? 'Argument' : 'Program' }}
    </button>
  </div>
</template>
