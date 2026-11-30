// Download worker: streams one audio file into the Origin Private File System with a sync access handle
// (the one OPFS write API every current browser has in a worker, Safari included). A partial file picks up
// where it stopped with a Range request, so a dropped connection costs only what was in flight.
//
//   in:  { type: 'start', dirs, trackId, url } | { type: 'abort' }   (the file is OPFS <dirs…>/<trackId>)
//   out: { type: 'progress', trackId, received, total } | { type: 'done', trackId, size }
//        | { type: 'error', trackId, message, network, aborted }

interface SyncHandle {
  getSize(): number | Promise<number>
  truncate(n: number): void | Promise<void>
  write(b: BufferSource, o: { at: number }): number
  flush(): void | Promise<void>
  close(): void | Promise<void>
}
type FileHandleWithSync = FileSystemFileHandle & { createSyncAccessHandle(): Promise<SyncHandle> }

let ctrl: AbortController | null = null
/** One file at a time: a new start waits for the last run to let go of its file handle */
let running: Promise<void> = Promise.resolve()

self.onmessage = (ev: MessageEvent<{ type: 'start'; dirs: string[]; trackId: string; url: string } | { type: 'abort' }>) => {
  const m = ev.data
  if (m.type === 'abort') ctrl?.abort()
  else running = running.then(() => run(m.dirs, m.trackId, m.url))
}

const post = (m: Record<string, unknown>) => (self as unknown as Worker).postMessage(m)

async function run(dirs: string[], trackId: string, url: string) {
  ctrl = new AbortController()
  const { signal } = ctrl
  let handle: SyncHandle | null = null
  try {
    let dir = await navigator.storage.getDirectory()
    for (const name of dirs) dir = await dir.getDirectoryHandle(name, { create: true })
    const file = (await dir.getFileHandle(trackId, { create: true })) as FileHandleWithSync
    handle = await file.createSyncAccessHandle()
    // The live transcoder can't resume: start those over
    const resumable = !url.includes('transcode=1')
    let at = resumable ? await handle.getSize() : 0
    if (!resumable) await handle.truncate(0)
    const res = await fetch(url, { signal, credentials: 'same-origin', headers: at ? { Range: `bytes=${at}-` } : {} })
    if (res.status === 416 && at > 0) return post({ type: 'done', trackId, size: at }) // already whole
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    let total = Number(res.headers.get('content-length') ?? 0)
    if (res.status === 206) {
      const m = /bytes (\d+)-\d+\/(\d+)/.exec(res.headers.get('content-range') ?? '')
      const start = m ? Number(m[1]) : 0
      if (m) total = Number(m[2])
      if (start !== at) {
        await handle.truncate(start)
        at = start
      }
    } else if (at) {
      // The server sent the whole file: start over
      await handle.truncate(0)
      at = 0
    }
    if (!res.body) throw new Error('No body')
    const reader = res.body.getReader()
    let lastPost = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      at += handle.write(value, { at })
      if (Date.now() - lastPost > 400) {
        lastPost = Date.now()
        post({ type: 'progress', trackId, received: at, total })
      }
    }
    await handle.flush()
    if (total && at < total) throw new TypeError('Connection closed early')
    post({ type: 'done', trackId, size: at })
  } catch (e) {
    const err = e as Error
    post({
      type: 'error',
      trackId,
      message: err.message,
      aborted: signal.aborted,
      // Lost connection (resume later) vs a real failure (no space, server refused)
      network: err instanceof TypeError || err.name === 'AbortError' || err.name === 'NetworkError',
    })
  } finally {
    await handle?.close()
  }
}
