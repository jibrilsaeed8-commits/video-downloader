/**
 * Loads background/service_worker.js against the stub `chrome` and records
 * which listeners it added during its synchronous first evaluation.
 *
 * Static imports run in order before this module's body, and the whole
 * module graph evaluates in one synchronous step (no top-level await), so
 * `atLoad` is read before any promise callback queued by the worker can run.
 * A listener added after an await, even of an already-settled value, is
 * missing from it.
 */

import { stub } from './chrome-stub-sw-install.js';
import '../../background/service_worker.js';

export { stub };

/** Event names of the listeners added while the worker's module evaluated, in order. */
export const atLoad = stub.registrations.map((r) => r.event);
