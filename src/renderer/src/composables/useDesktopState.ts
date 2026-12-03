import { type ShallowRef, onScopeDispose, shallowRef } from 'vue'
import type { UiState } from '../../../shared/api'

/**
 * Follows the state of the window sent by the main process.
 * @returns The state, null until first received.
 */
export function useDesktopState (): Readonly<ShallowRef<UiState | null>> {
  const state = shallowRef<UiState | null>(null)
  let received = false
  const stop = window.desktop.onState(value => {
    received = true
    state.value = value
  })
  void window.desktop.getState().then(value => {
    if (!received) {
      state.value = value
    }
  })
  onScopeDispose(stop)
  return state
}
