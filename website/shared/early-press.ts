/**
 * Runs in the head, before the page has any other script: a press on a control
 * that is drawn but not alive yet is written down on `<html>`, by the name in
 * its `data-early`, and the control answers it as soon as it can
 * (composables/useEarlyPress.ts). Without it a menu pressed while the page
 * still loads does nothing, and reads as broken.
 */
export const EARLY_PRESS_SCRIPT = `addEventListener('click',function(e){var t=e.target.closest&&e.target.closest('[data-early]');if(t)document.documentElement.setAttribute('data-early-press',t.getAttribute('data-early'))},true)`
