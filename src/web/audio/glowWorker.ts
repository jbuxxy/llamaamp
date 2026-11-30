// Paints the ambient canvas off the page's main thread, so a busy page can't stutter it and it can't slow the page.
import { glowRunner, type GlowUpdate } from './glowScene'

type Message = GlowUpdate & { canvas?: OffscreenCanvas }
const scope = self as unknown as { onmessage: (e: MessageEvent<Message>) => void; postMessage: (fps: number) => void }

let runner: ReturnType<typeof glowRunner> | null = null
scope.onmessage = ({ data: { canvas, ...update } }) => {
  if (canvas) runner = glowRunner(canvas, (fps) => scope.postMessage(fps))
  runner?.update(update)
}
