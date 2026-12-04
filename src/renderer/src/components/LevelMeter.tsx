/** React wrapper around the canvas level meter; the parent feeds RMS values through a ref. */
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from 'react'
import { LevelMeter as Meter } from '../levelMeter.js'

export interface LevelMeterHandle {
  /** Feed the latest RMS measurement (0 to 1). */
  setRms(rms: number): void
  /** Start or stop the animation loop. */
  setRunning(running: boolean): void
  /** Clear the history to silence. */
  reset(): void
}

export interface LevelMeterProps {
  /** Number of bars; 40 by default. */
  readonly bars?: number
  readonly className?: string | undefined
}

export const LevelMeter = forwardRef<LevelMeterHandle, LevelMeterProps>(function LevelMeter(
  { bars = 40, className }, ref,
) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const meter = useMemo(() => new Meter(bars), [bars])

  useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null) return
    meter.attach(canvas)
    const observer = new ResizeObserver(() => { meter.resize() })
    observer.observe(canvas)
    return () => {
      observer.disconnect()
      meter.detach()
    }
  }, [meter])

  useImperativeHandle(ref, () => ({
    setRms: value => { meter.setRms(value) },
    setRunning: running => { meter.setRunning(running) },
    reset: () => { meter.reset() },
  }), [meter])

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />
})
