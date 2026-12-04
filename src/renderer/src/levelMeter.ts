/**
 * Canvas level meter: a scrolling history of bars fed by RMS measurements, redrawn at
 * about 30 frames per second. It is plain DOM code (no React) so a 20 Hz level feed
 * never re-renders the component tree.
 */
import { levelFromRms, scrollHistory, smoothLevel } from './dsp.js'

export class LevelMeter {
  private readonly history: Float32Array
  private canvas: HTMLCanvasElement | undefined
  private context: CanvasRenderingContext2D | undefined
  private width = 0
  private height = 0
  private ratio = 1
  /** Latest measurement and the smoothed value actually drawn, both in [0, 1]. */
  private target = 0
  private display = 0
  private running = false
  private frame = 0
  private lastTime = 0

  constructor(readonly bars = 40, private readonly fps = 30) {
    this.history = new Float32Array(bars)
  }

  /**
   * Bind the meter to a canvas element and draw once.
   * @param canvas - the element to draw into; its CSS `color` sets the bar colour.
   */
  attach(canvas: HTMLCanvasElement): void {
    this.canvas = canvas
    this.context = canvas.getContext('2d') ?? undefined
    this.resize()
  }

  /** Unbind the canvas and stop animating. */
  detach(): void {
    this.setRunning(false)
    this.canvas = undefined
    this.context = undefined
  }

  /** Match the backing store to the element's size and the display's pixel density. */
  resize(): void {
    const canvas = this.canvas
    if (canvas === undefined) return
    const ratio = Math.min(window.devicePixelRatio || 1, 3)
    const width = Math.max(1, Math.round(canvas.clientWidth * ratio))
    const height = Math.max(1, Math.round(canvas.clientHeight * ratio))
    if (width !== canvas.width || height !== canvas.height) {
      canvas.width = width
      canvas.height = height
    }
    this.width = width
    this.height = height
    this.ratio = ratio
    this.draw()
  }

  /**
   * Feed the latest loudness measurement.
   * @param value - RMS in [0, 1]; zero when the microphone is closed.
   */
  setRms(value: number): void {
    this.target = levelFromRms(value)
  }

  /**
   * Start or stop the animation loop. Browsers suspend animation frames in hidden
   * windows, so a hidden overlay costs nothing even while "running".
   * @param running - true to animate.
   */
  setRunning(running: boolean): void {
    if (running === this.running) return
    this.running = running
    if (running) {
      this.lastTime = 0
      this.frame = requestAnimationFrame(this.tick)
    } else {
      cancelAnimationFrame(this.frame)
      this.frame = 0
    }
  }

  /** Clear the history to silence, so a new session starts from an empty meter. */
  reset(): void {
    this.history.fill(0)
    this.target = 0
    this.display = 0
    this.draw()
  }

  private readonly tick = (now: number): void => {
    this.frame = 0
    if (!this.running) return
    const interval = 1000 / this.fps
    // The display refresh may be faster than the meter's; skip frames to hold ~30 fps.
    if (this.lastTime !== 0 && now - this.lastTime < interval) {
      this.frame = requestAnimationFrame(this.tick)
      return
    }
    const dt = this.lastTime === 0 ? interval / 1000 : Math.min((now - this.lastTime) / 1000, 0.1)
    this.lastTime = now
    this.display = smoothLevel(this.display, this.target, dt)
    scrollHistory(this.history, this.display)
    this.draw()
    this.frame = requestAnimationFrame(this.tick)
  }

  private draw(): void {
    const context = this.context
    if (context === undefined) return
    context.clearRect(0, 0, this.width, this.height)
    const gap = Math.max(1, Math.round(this.ratio))
    const barWidth = Math.max(1, (this.width - gap * (this.bars - 1)) / this.bars)
    context.fillStyle = this.colour()
    for (let i = 0; i < this.bars; i++) {
      const level = this.history[i] ?? 0
      const barHeight = Math.max(barWidth, level * this.height)
      // Older bars fade towards the left so the newest audio reads brightest.
      context.globalAlpha = 0.28 + 0.72 * ((i + 1) / this.bars)
      context.beginPath()
      context.roundRect(i * (barWidth + gap), (this.height - barHeight) / 2, barWidth, barHeight, barWidth / 2)
      context.fill()
    }
    context.globalAlpha = 1
  }

  private colour(): string {
    return this.canvas === undefined ? '#60cdff' : getComputedStyle(this.canvas).color
  }
}
