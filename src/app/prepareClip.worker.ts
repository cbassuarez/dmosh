import { inspectSourceTimeline } from '../mosh/sourceFrames'
import { fastProxy } from '../mosh/fastProxy'
import type { PreparedSource } from '../mosh/mediaPreparation'
import type { PreparationUpdate } from './openingPreview'

const report = (data: PreparationUpdate) => self.postMessage(data)
self.onmessage = async ({ data: { file, end } }: MessageEvent<{ file: File; end?: number }>) => {
  self.onmessage = null
  try {
    report({ phase: 'Preparing clip' })
    try {
      const fast = await fastProxy(file, new AbortController().signal, progress => report({ phase: 'Preparing clip', progress }),
        end ? {
          end, ready: opening => report({ opening }),
          timeline: sourceTimeline => report({ sourceTimeline }),
          resetStream: () => report({ resetStream: true }),
          fragment: fragment => self.postMessage({ fragment }, { transfer: [fragment.buffer] }),
        } : undefined)
      if (fast) {
        report(fast)
        return
      }
    } catch { /* An unsupported native codec can still be read by FFmpeg. */ }
    if (end) await new Promise<void>(resume => {
      self.addEventListener('message', () => resume(), { once: true })
      report({ fallback: true })
    })
    let source: PreparedSource | undefined
    const timeline = await inspectSourceTimeline(file, undefined,
      (phase, progress) => report({ phase, progress }),
      prepared => { source = prepared })
    if (!source) throw new Error('Missing preview source')
    report({ source, timeline })
  } catch (error) {
    report({ error: String(error), name: error instanceof Error ? error.name : 'Error' })
  }
}
