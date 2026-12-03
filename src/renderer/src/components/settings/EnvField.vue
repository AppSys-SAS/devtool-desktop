<script setup lang="ts">
import { Plus, X } from '@lucide/vue'
import type { LauncherDraft } from '../../../../shared/api'

const env = defineModel<LauncherDraft['env']>({ required: true })

/**
 * Changes the name or the value of one variable.
 * @param index Its position.
 * @param field The part changed.
 * @param value Its new text.
 */
function setVariable (index: number, field: 'key' | 'value', value: string): void {
  env.value = env.value.map((variable, position) => position === index ? { ...variable, [field]: value } : variable)
}

/**
 * Removes one variable.
 * @param index Its position.
 */
function removeVariable (index: number): void {
  env.value = env.value.filter((_, position) => position !== index)
}
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <div
      v-for="(variable, index) in env"
      :key="index"
      class="flex items-center gap-1.5"
    >
      <input
        :value="variable.key"
        class="field h-7 w-40 font-mono text-xs"
        placeholder="NAME"
        aria-label="Variable name"
        spellcheck="false"
        @input="setVariable(index, 'key', ($event.target as HTMLInputElement).value)"
      >
      <span class="text-muted-foreground">=</span>
      <input
        :value="variable.value"
        class="field h-7 flex-1 font-mono text-xs"
        placeholder="value"
        aria-label="Variable value"
        spellcheck="false"
        @input="setVariable(index, 'value', ($event.target as HTMLInputElement).value)"
      >
      <button
        type="button"
        class="button button-ghost button-icon size-7 text-muted-foreground"
        :aria-label="`Remove ${variable.key || 'the variable'}`"
        @click="removeVariable(index)"
      >
        <X class="size-3" />
      </button>
    </div>
    <button
      type="button"
      class="button button-ghost h-7 self-start px-2 text-xs text-muted-foreground"
      @click="env = [...env, { key: '', value: '' }]"
    >
      <Plus class="size-3" />
      Variable
    </button>
  </div>
</template>
