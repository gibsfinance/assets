import { describe, expect, it } from 'vitest'
import { DeadlinePassed, NO_DEADLINE, untilAborted } from './deadline'

describe('untilAborted', () => {
  it('returns the task result when the deadline has not passed', async () => {
    expect(await untilAborted(Promise.resolve(7), NO_DEADLINE)).toBe(7)
  })

  it('passes a task failure through', async () => {
    await expect(untilAborted(Promise.reject(new Error('read failed')), NO_DEADLINE)).rejects.toThrow('read failed')
  })

  it('fails at once when the deadline has already passed', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(untilAborted(new Promise(() => {}), controller.signal)).rejects.toBeInstanceOf(DeadlinePassed)
  })

  it('handles a task that fails after an expired deadline was already reported', async () => {
    const controller = new AbortController()
    controller.abort()
    const unhandled: unknown[] = []
    const record = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', record)
    let failTask = (_error: Error) => {}
    const task = new Promise<never>((_resolve, reject) => (failTask = reject))
    await expect(untilAborted(task, controller.signal)).rejects.toBeInstanceOf(DeadlinePassed)
    failTask(new Error('late failure'))
    await new Promise((resolve) => setTimeout(resolve, 10))
    process.off('unhandledRejection', record)
    expect(unhandled).toEqual([])
  })

  it('fails when the deadline passes while the task is still running', async () => {
    const controller = new AbortController()
    const waiting = untilAborted(new Promise(() => {}), controller.signal)
    controller.abort()
    await expect(waiting).rejects.toBeInstanceOf(DeadlinePassed)
  })

  it('drops its listener once the task has settled', async () => {
    const controller = new AbortController()
    let listeners = 0
    const original = controller.signal.addEventListener.bind(controller.signal)
    controller.signal.addEventListener = ((...args: Parameters<typeof original>) => {
      listeners += 1
      return original(...args)
    }) as typeof original
    await untilAborted(Promise.resolve(1), controller.signal)
    controller.abort()
    expect(listeners).toBe(1)
  })
})
