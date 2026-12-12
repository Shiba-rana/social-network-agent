import { logger as defaultLogger } from '../../config/logger.js';

const DEFAULT_RECOVERY_INTERVAL_MS = 30_000;

/**
 * Controlled periodic scheduler for ConversationManager.recoverExpiredLeases().
 * Guarantees:
 * - No duplicate recovery workers when start() is called more than once.
 * - No overlapping recovery runs if a previous tick is still in flight.
 * - Clean timer teardown during graceful shutdown.
 *
 * @param {{
 *   conversationManager: { recoverExpiredLeases: (now?: Date) => Promise<any> },
 *   intervalMs?: number,
 *   logger?: typeof defaultLogger,
 * }} deps
 */
export function createLeaseRecoveryScheduler({
  conversationManager,
  intervalMs = DEFAULT_RECOVERY_INTERVAL_MS,
  logger = defaultLogger,
}) {
  let timer = null;
  let inFlight = false;
  let started = false;

  async function runOnce() {
    if (inFlight) {
      return { skipped: true };
    }
    inFlight = true;
    try {
      const result = await conversationManager.recoverExpiredLeases();
      return { skipped: false, ...result };
    } catch (err) {
      logger.error('Conversation lease recovery sweep failed', { error: err });
      return { skipped: false, error: true };
    } finally {
      inFlight = false;
    }
  }

  async function start() {
    if (started) {
      return { alreadyStarted: true };
    }
    started = true;

    // Immediate startup recovery sweep after DB connection
    const initial = await runOnce();

    // If stop() was invoked while initial sweep was running, do not arm timer
    if (!started) {
      return { alreadyStarted: false, initial };
    }

    timer = setInterval(() => {
      void runOnce();
    }, intervalMs);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    return { alreadyStarted: false, initial };
  }

  function stop() {
    started = false;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    start,
    stop,
    runOnce,
    isRunning: () => started,
    isInFlight: () => inFlight,
  };
}
