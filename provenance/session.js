import {
  COLLECTION_CHECK_CAP,
  MAX_IN_FLIGHT,
  checkProvenance,
  collectionCheckIds,
  createLimiter,
  resultStatusMessage,
} from './check.js';

export function createClickLock() {
  let locked = false;
  return {
    acquire() {
      if (locked) return false;
      locked = true;
      return true;
    },
    release() {
      locked = false;
    },
    get locked() { return locked; },
  };
}

export function createProvenanceSession(options = {}) {
  const limiter = options.limiter ?? createLimiter(options.maxInFlight ?? MAX_IN_FLIGHT);
  let controller = null;
  let generation = 0;
  let active = false;
  let current = Promise.resolve();

  function abort() {
    if (controller) controller.abort();
  }

  async function run(input) {
    const previous = current;
    abort();
    const mine = ++generation;
    controller = new AbortController();
    active = true;
    const signal = controller.signal;
    const work = (async () => {
      await previous.catch(() => {});
      if (mine !== generation || signal.aborted) {
        const err = new Error('The check was cancelled.');
        err.code = 'aborted';
        throw err;
      }
      const result = await checkProvenance(input, {
        fetch: options.fetch,
        limiter,
        signal,
        sleep: options.sleep,
        random: options.random,
        onProgress: (progress) => {
          if (mine !== generation) return;
          options.onProgress?.(progress);
        },
      });
      if (mine !== generation || signal.aborted) {
        const err = new Error('The check was cancelled.');
        err.code = 'aborted';
        throw err;
      }
      return { result, status: resultStatusMessage(result) };
    })();
    current = work;
    try {
      return await work;
    } finally {
      if (mine === generation) {
        active = false;
        controller = null;
      }
    }
  }

  return {
    run,
    abort,
    limiter,
    get active() { return active; },
    sampleIds(ids, all = false) {
      return collectionCheckIds(ids, { all, cap: options.cap ?? COLLECTION_CHECK_CAP });
    },
  };
}
