/**
 * @module item-image/deadline
 * One time limit per item request. Every step (chain reads, the metadata download, the picture load) gets
 * the time that is left, so the request as a whole stays near its budget.
 */

/** A signal that never aborts. The default when a step has no request deadline. */
export const NO_DEADLINE: AbortSignal = new AbortController().signal

/** Thrown when a step gives up because the request deadline has passed. */
export class DeadlinePassed extends Error {
  constructor() {
    super('deadline passed')
  }
}

/**
 * Wait for a task, or fail as soon as the deadline passes. The task itself is not cancelled; its result is
 * dropped. The listener is removed when the task settles, so a long-lived deadline does not collect listeners.
 *
 * @param task The work to wait for.
 * @param deadline The signal that aborts when the request's time is up.
 * @returns The task's result, or a `DeadlinePassed` rejection.
 */
export function untilAborted<Value>(task: Promise<Value>, deadline: AbortSignal): Promise<Value> {
  if (deadline.aborted) {
    // The task's own rejection would otherwise be unhandled, which stops the process.
    task.catch(() => {})
    return Promise.reject(new DeadlinePassed())
  }
  return new Promise<Value>((resolve, reject) => {
    const stop = (): void => reject(new DeadlinePassed())
    deadline.addEventListener('abort', stop, { once: true })
    task.then(resolve, reject).finally(() => deadline.removeEventListener('abort', stop))
  })
}
