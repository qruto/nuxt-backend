import type { LabelTree } from '../format.js'

/**
 * The error page of a page that can't load for now (a 503): the page guard's
 * answer when the backend does not say who the person is or what they hold,
 * and any other 503 an app with no `error.vue` of its own shows.
 */
const UNAVAILABLE_LABELS = {
  title: 'This page can\'t load right now',
  message: 'The server isn\'t answering. Try again in a moment.',
  retry: 'Try again',
} satisfies LabelTree

export default UNAVAILABLE_LABELS
