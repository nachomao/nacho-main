"use client"

import { useEffect, useState } from "react"
import { useMotionPreference } from "@/lib/motion-preference"
import { motionMs } from "@/lib/motion-timing"
import { RollingNumber } from "@/components/rolling-number"

interface AnimatedNumberProps {
  /** 目标数值 */
  value: number
  /** 起始数值，默认 0 */
  from?: number
  /** 动画时长（毫秒） */
  duration?: number
  /** 小数位数 */
  decimals?: number
  /** 启动延迟（毫秒），用于错落进场 */
  delay?: number
  /** @deprecated 数值更新现在始终从上一个值滚动，以保持统一的 iOS 风格。 */
  animateFromPrevious?: boolean
  prefix?: string
  suffix?: string
  className?: string
}

export function AnimatedNumber({
  value,
  from = 0,
  duration = motionMs.entrance,
  decimals = 0,
  delay = 0,
  prefix = "",
  suffix = "",
  className,
}: AnimatedNumberProps) {
  const { reduceMotion } = useMotionPreference()
  const [entered, setEntered] = useState(reduceMotion)
  const shown = entered || reduceMotion
  const enterDuration = Math.min(500, Math.max(400, duration))
  const stagger = Math.min(delay, 600 - enterDuration)

  useEffect(() => {
    if (entered) return
    if (reduceMotion) {
      setEntered(true)
      return
    }
    const timer = window.setTimeout(() => setEntered(true), stagger)
    return () => window.clearTimeout(timer)
  }, [entered, reduceMotion, stagger])

  return (
    <span
      className={className}
      style={{ display: "inline-flex", alignItems: "center", verticalAlign: "middle" }}
    >
      <span
        data-number-entered={entered}
        style={{
          display: "inline-flex",
          alignItems: "center",
          lineHeight: "inherit",
          filter: shown ? "blur(0)" : "blur(1px)",
          transform: shown ? "translateY(0)" : "translateY(4px)",
          opacity: shown ? 1 : 0.5,
          fontVariantNumeric: "tabular-nums",
          transition: `transform ${enterDuration}ms var(--motion-ease), filter var(--motion-tab) ease-out, opacity ${enterDuration}ms ease-out`,
        }}
      >
        <RollingNumber
          value={shown ? value : from}
          decimals={decimals}
          prefix={prefix}
          suffix={suffix}
        />
      </span>
    </span>
  )
}
