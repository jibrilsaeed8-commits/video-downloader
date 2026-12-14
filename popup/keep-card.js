/**
 * keep-card.js — when the popup may keep a card's DOM node instead of
 * swapping in a fresh one.
 *
 * A card is rebuilt when anything in its data changes, but some of that data
 * (late details about the source, say) doesn't show while a job runs. Swapping
 * the node then replaces the Cancel button under the pointer for nothing, and
 * a click can land on a button that is gone. So a card with a running job that
 * would look exactly the same is kept. Its controls (Cancel, Stop, Hide) go by
 * the job's or the source's id, so the kept node stays correct. Cards without
 * a running job hold the source and option in their buttons and are always
 * rebuilt.
 */

/** Job states that are still running. */
export const ACTIVE = new Set(['queued', 'running', 'muxing', 'saving', 'recording']);

/**
 * @param {{state: string}|null|undefined} job  the card's job
 * @param {string} oldHtml  the current node's HTML, with progress brought up to date
 * @param {string} freshHtml  the HTML of a freshly rendered card
 */
export function keepCard(job, oldHtml, freshHtml) {
  return !!job && ACTIVE.has(job.state) && oldHtml === freshHtml;
}
