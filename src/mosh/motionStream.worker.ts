// This worker owns one continuous MPEG-4 prediction chain. Suspend only stdin
// while a new proxy fragment is being prepared. No shared memory is required.
type Read = (fd: number, iov: number, count: number, read: number) => number
type Entry = (argc: number, argv: number) => void
interface Core {
  DEFAULT_ARGS: string[]
  stringsToPtr(args: string[]): number
  setLogger(handler: (entry: { message: string }) => void): void
  _ffmpeg: Entry
  asm: { ya: Entry }
  ret: number
  HEAPU32: Uint32Array
  HEAPU8: Uint8Array
  FS: { readFile(name: string): Uint8Array }
}
interface Start { coreURL: string; wasmURL: string; args: string[] }
const jspi = WebAssembly as typeof WebAssembly & {
  Suspending: new (fn: (...args: Parameters<Read>) => number | Promise<number>) => WebAssembly.ImportValue
  promising(fn: Entry): (...args: Parameters<Entry>) => Promise<void>
}

const fragments: Uint8Array[] = []
let offset = 0, eof = false
let wake: (() => void) | undefined

async function convert({ coreURL, wasmURL, args }: Start) {
  const factory = (await import(/* @vite-ignore */ coreURL)).default
  const wasm = await WebAssembly.compileStreaming(fetch(wasmURL))
  async function stdin(iov: number, count: number, read: number) {
    while (!fragments.length && !eof) await new Promise<void>(resolve => { wake = resolve })
    const memory = core.HEAPU32
    let bytes = 0
    for (let i = 0; i < count && fragments.length; i++) {
      const index = (iov >>> 2) + 2 * i
      const size = memory[index + 1]
      const data = fragments[0].subarray(offset, offset + size)
      core.HEAPU8.set(data, memory[index])
      offset += data.length
      bytes += data.length
      if (offset === fragments[0].length) { fragments.shift(); offset = 0 }
      if (data.length < size) break
    }
    memory[read >>> 2] = bytes
    return 0
  }
  // @ffmpeg/core 0.12.10 minifies _fd_read and _ffmpeg. Fail closed if the
  // glue changes. Ordinary FFmpeg jobs never use this instance or these hooks.
  const core: Core = await factory({
    instantiateWasm(imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance) => void) {
      const read = imports.a.x as Read
      if (read.name !== '_fd_read') throw new Error('Unknown FFmpeg input ABI')
      imports.a.x = new jspi.Suspending((fd, iov, count, ptr) =>
        fd === 0 ? stdin(iov, count, ptr) : read(fd, iov, count, ptr))
      const instance = new WebAssembly.Instance(wasm, imports)
      receive(instance)
      return instance.exports
    },
  })
  if (!core._ffmpeg.toString().includes('Module["asm"]["ya"]')) throw new Error('Unknown FFmpeg entry point')
  // Only count actual encoded frames. Receiving more source fragments
  // cannot tell us whether the encoder is still making progress.
  core.setLogger(({ message }) => {
    const match = /^\s*frame=\s*(\d+)/.exec(message)
    if (match) self.postMessage({ frame: Number(match[1]) })
  })
  // These video-only fragments already declare the codec in their first
  // header. Avoid waiting for seconds of packets to estimate an unused FPS.
  const argv = [...core.DEFAULT_ARGS, '-xerror', '-analyzeduration', '1', '-probesize', '32768',
    '-f', 'mov', '-i', 'pipe:0', ...args, '-fs', String(32 * 1024 * 1024), 'motion.avi']
  try { await jspi.promising(core.asm.ya)(argv.length, core.stringsToPtr(argv)) }
  catch (error) {
    // The core's normal exec wrapper also catches exit via abort().
    if (!(error instanceof Error) || !error.message.startsWith('Aborted')) throw error
  }
  if (!eof || fragments.length || core.ret !== 0) throw new Error('Incomplete conversion')
  const avi = core.FS.readFile('motion.avi')
  self.postMessage(avi, { transfer: [avi.buffer] })
}

self.onmessage = ({ data }: MessageEvent<Start | Uint8Array | null>) => {
  if (data === null) eof = true
  else if (data instanceof Uint8Array) fragments.push(data)
  else { void convert(data).catch(() => self.postMessage(null)); return }
  wake?.()
  wake = undefined
}
export {}
