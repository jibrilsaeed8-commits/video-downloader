// Shared async helpers for the tests.

/** Let timers and promise chains queued so far run (one macrotask). */
export const tick = () => new Promise((r) => setTimeout(r, 0));
/** Let everything queued before the next I/O phase run. */
export const flush = () => new Promise((r) => setImmediate(r));
/** Wait `ms` real milliseconds. */
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
