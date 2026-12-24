/**
 * Loads background/service_worker.js against the stub `chrome` and records
 * which listeners it added during its synchronous first evaluation.
 *
 * Static imports run in order before this module's body. While no module in
 * the worker's graph uses top-level await, all of it evaluates in one
 * synchronous step, so `atLoad` is read before any promise callback queued by
 * the worker can run: a listener added after an await, even of an
 * already-settled value, is missing from it. A top-level await would delay
 * this body until the worker had finished, so that is checked first.
 */

import assert from 'node:assert/strict';
import { stub, microtaskRan } from './chrome-stub-sw-install.js';
import '../../background/service_worker.js';

assert.equal(microtaskRan, false, 'worker graph evaluated asynchronously');

export { stub };

/** Event names of the listeners added while the worker's module evaluated, in order. */
export const atLoad = stub.registrations.map((r) => r.event);
