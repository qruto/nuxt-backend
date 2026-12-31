import { computed, type ComputedRef } from 'vue'
import { useDeletionNotice } from '../../auth/composables/use-deletion-notice'
import { useVisiting } from '../../core/utils/visiting'
import { useMaintenanceNotice } from '../../flags/composables/use-flags'

// Whether the frame of a ready-made page places `<BackendNotices>`: while a
// notice that holds for every page applies, an administrator's visit, the
// app's maintenance or the account's scheduled deletion. Read cheaply in the
// frame's setup, so a page with no notice has no region for one; the region
// then shows every notice that applies.

/**
 * Whether a notice the frame answers for applies now: the visit from the
 * session as the base module holds it, the maintenance notice from the
 * flags and the deletion from the account, live in the browser (none
 * while the app's api is not generated).
 */
export function useFrameNotices(): ComputedRef<boolean> {
  const visiting = useVisiting()
  const maintenance = useMaintenanceNotice()
  const { visible: deletion } = useDeletionNotice()
  return computed(() => visiting.value || maintenance.value !== null || deletion.value)
}
