"use client"

import { useEffect, useState } from "react"
import { useMotionPreference } from "@/lib/motion-preference"
import { motionMs } from "@/lib/motion-timing"
import { rollingSlots, getRollingDirection, type RollingDirection } from "@/lib/number-animation"

interface RollingNumberProps {
  /** 目标数值 */
  value: number
  /** 小数位数 */
  decimals?: number
  /** 单个数字滚动时长（毫秒） */
  duration?: number
  prefix?: string
  suffix?: string
  className?: string
}

/**
 * iOS 风格的逐位数字滚动（里程表 / odometer 效果）。
 * 只滚动发生变化的字符：数值增加时旧数字向上离场、新数字从下方进入；
 * 数值减少时方向相反。未变化的字符保持静止，轮询到相同值时完全不动画。
 */
function RollingCharacter({
  previous,
  next,
  direction,
  delay,
  duration,
}: {
  previous: string
  next: string
  direction: Exclude<RollingDirection, "none">
  delay: number
  duration: number
}) {
  const timing = `${duration}ms var(--motion-ease) ${delay}ms both`
  const offset = direction === "up" ? "100%" : "-100%"

  return (
    <span
      style={{
        position: "relative",
        display: "inline-block",
        // 使用当前行高而不是字号高度，确保数字与同一徽标内的文字严格共用基线盒。
        height: "1lh",
        lineHeight: "inherit",
        overflow: "hidden",
        verticalAlign: "bottom",
      }}
    >
      <span
        style={{
          display: "inline-block",
          visibility: "hidden",
        }}
      >
        {next === " " ? previous : next}
      </span>
      <span
        aria-hidden="true"
        style={{
          position: "absolute",
          inset: 0,
          animation: `digit-out ${timing}`,
          transform: `translateY(calc(-1 * ${offset}))`,
        }}
      >
        {previous === " " ? "\u00a0" : previous}
      </span>
      <span
        aria-hidden="true"
        style={{
          position: "absolute",
          inset: 0,
          animation: `digit-in ${timing}`,
          transform: `translateY(${offset})`,
        }}
      >
        {next === " " ? "\u00a0" : next}
      </span>
    </span>
  )
}

export function RollingNumber({
  value,
  decimals = 0,
  duration = motionMs.update,
  prefix = "",
  suffix = "",
  className,
}: RollingNumberProps) {
  const text = value.toFixed(decimals)
  const { reduceMotion } = useMotionPreference()
  const [transition, setTransition] = useState({ previous: text, next: text })
  // 仅当显示文本变化时重新对齐；中断时以上一个目标为起点，不排队播放历史值。
  if (transition.next !== text) {
    setTransition({ previous: reduceMotion ? text : transition.next, next: text })
  }
  const direction = reduceMotion ? "none" : getRollingDirection(Number(transition.previous), value)
  const slots = rollingSlots(direction === "none" ? text : transition.previous, text)
  const rollDuration = Math.min(290, Math.max(200, duration))
  const total = rollDuration + Math.max(...slots.map((slot) => slot.delay))

  useEffect(() => {
    if (transition.previous === transition.next) return
    const finish = () => setTransition({ previous: text, next: text })
    if (direction === "none") return finish()
    const timer = window.setTimeout(finish, total)
    return () => window.clearTimeout(timer)
  }, [transition, direction, text, total])

  return (
    <span
      className={className}
      aria-label={`${prefix}${text}${suffix}`}
      data-rolling-direction={direction}
      data-rolling-from={transition.previous}
      data-rolling-to={transition.next}
      style={{
        display: "inline-flex",
        alignItems: "center",
        lineHeight: "inherit",
        fontVariantNumeric: "tabular-nums",
      }}
    >
      <span aria-hidden="true">{prefix}</span>
      {slots.map(({ from, to, place, delay }) =>
        from !== to && direction !== "none" ? (
          <RollingCharacter
            key={`${place}-${from}-${to}`}
            previous={from}
            next={to}
            direction={direction}
            delay={delay}
            duration={rollDuration}
          />
        ) : (
          <span key={place} style={{ display: "inline-block" }}>{to}</span>
        ),
      )}
      <span aria-hidden="true">{suffix}</span>
    </span>
  )
}
