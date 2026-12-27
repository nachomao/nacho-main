"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { motionMs } from "@/lib/motion-timing"

/** 仅标记最近变化的行。同一行再次更新时替换旧计时，不改变数据寿命。 */
export function useMotionFlash() {
  const [id, setId] = useState<string | null>(null)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const flash = useCallback((next: string) => {
    window.clearTimeout(timer.current)
    setId(next)
    timer.current = window.setTimeout(() => setId(null), motionMs.update)
  }, [])
  return [id, flash] as const
}
