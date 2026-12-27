"use client"

import { useEffect } from "react"
import { useMotionPreference } from "@/lib/motion-preference"
import { motionMs } from "@/lib/motion-timing"

/** 只负责已有步骤之间的交接，业务确认、保存、超时由各表单独立处理。 */
export function useStepExit(leaving: boolean, onDone: () => void) {
  const { reduceMotion } = useMotionPreference()
  useEffect(() => {
    if (!leaving) return
    const timer = window.setTimeout(onDone, reduceMotion ? 0 : motionMs.overlayOut)
    return () => window.clearTimeout(timer)
  }, [leaving, onDone, reduceMotion])
}
