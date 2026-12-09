import { computed, ref, shallowRef } from 'vue'
import type { ConfigProblem, ConfigView, LauncherDraft, LauncherType } from '../../../shared/api'
import { DEFAULT_CONFIG_FOLDER } from '../../../shared/devtool'

/** A launcher of the form. */
export interface DraftEntry {
  /** Identity of the entry in the form, stable while its key is edited. */
  id: number
  isNew: boolean
  draft: LauncherDraft
}

/**
 * Copies the drafts out of their reactive wrappers, at any depth, so that they can be sent to the main process.
 * @param entries The entries of the form.
 * @returns The drafts.
 */
function plainDrafts (entries: DraftEntry[]): LauncherDraft[] {
  return JSON.parse(JSON.stringify(entries.map(entry => entry.draft))) as LauncherDraft[]
}

/**
 * Edits the launchers of the configuration file.
 * @returns The configuration, the launchers being edited, their problems, how many times the file was read, and the
 * actions of the form.
 */
export function useLauncherSettings () {
  const config = shallowRef<ConfigView | null>(null)
  const entries = ref<DraftEntry[]>([])
  const problems = shallowRef<ConfigProblem[]>([])
  const saving = shallowRef(false)
  const saved = shallowRef('')
  const reads = shallowRef(0)
  let nextId = 0

  const dirty = computed(() => JSON.stringify(entries.value.map(entry => entry.draft)) !== saved.value)

  /**
   * Reads the configuration file again, dropping the changes of the form.
   * @returns Resolves once read.
   */
  async function load (): Promise<void> {
    const view = await window.desktop.readConfig()
    config.value = view
    problems.value = view.problems
    entries.value = view.launchers.map(draft => ({ id: nextId++, isNew: false, draft }))
    saved.value = JSON.stringify(view.launchers)
    reads.value++
  }

  /**
   * Adds an empty launcher to the form, the configuration folder of the devtool filled in.
   * @param type What the launcher runs.
   * @param slug Its key.
   * @returns The entry added.
   */
  function add (type: LauncherType = 'command', slug = ''): DraftEntry {
    const entry: DraftEntry = { id: nextId++, isNew: true, draft: { slug, type, name: '', folder: '', command: [], version: '', configFolder: DEFAULT_CONFIG_FOLDER, node: '', ports: {}, env: [], wsl: '' } }
    entries.value.push(entry)
    return entry
  }

  /**
   * Gives a key that no launcher of the form has, from a base.
   * @param base The base.
   * @returns The base, else the base followed by the first free number from 2.
   */
  function freeSlug (base: string): string {
    const taken = new Set(entries.value.map(entry => entry.draft.slug.toLowerCase()))
    let slug = base
    for (let index = 2; taken.has(slug.toLowerCase()); index++) {
      slug = `${base}-${index}`
    }
    return slug
  }

  /**
   * Removes a launcher from the form.
   * @param id The entry.
   */
  function remove (id: number): void {
    entries.value = entries.value.filter(entry => entry.id !== id)
  }

  /**
   * Writes the launchers of the form into the configuration file.
   * @returns Resolves once written or refused, the problems being kept, with whether the file was written.
   */
  async function save (): Promise<boolean> {
    saving.value = true
    try {
      const result = await window.desktop.saveConfig(plainDrafts(entries.value), config.value?.stamp ?? '')
      problems.value = result.problems
      if (result.saved) {
        await load()
      }
      return result.saved
    } catch (error) {
      problems.value = [{ path: '', message: error instanceof Error ? error.message : String(error) }]
      return false
    } finally {
      saving.value = false
    }
  }

  /**
   * Lists the problems of one launcher of the form.
   * @param slug The key of the launcher.
   * @returns Its problems.
   */
  function problemsOf (slug: string): ConfigProblem[] {
    return problems.value.filter(problem => problem.path === `launchers.${slug}` || problem.path.startsWith(`launchers.${slug}.`))
  }

  /**
   * Shows a problem that is not about one launcher.
   * @param message The problem.
   */
  function showProblem (message: string): void {
    problems.value = [...problems.value, { path: '', message }]
  }

  const fileProblems = computed(() => problems.value.filter(problem => !entries.value.some(entry => problemsOf(entry.draft.slug).includes(problem))))

  return { config, entries, dirty, saving, reads: computed(() => reads.value), problems: computed(() => problems.value), fileProblems, load, add, freeSlug, remove, save, problemsOf, showProblem }
}
