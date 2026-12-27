"use client"

import { usePathname } from "next/navigation"
import { useLayoutEffect, useRef, type ReactNode } from "react"
import { holdForegroundMotion } from "@/lib/foreground-motion"
import { useMotionPreference } from "@/lib/motion-preference"
import { easeOut, motionMs } from "@/lib/motion-timing"

/**
 * App Router 的 children 是实时槽位。只过渡新页面，不复制旧 DOM、表单或焦点。
 * 同路由的数据刷新保留原节点。新选择打断路由动画，让出唯一的主转场。
 */
export function PageTransition({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const { reduceMotion } = useMotionPreference()
  const ref = useRef<HTMLDivElement>(null)
  const previous = useRef(pathname)

  useLayoutEffect(() => {
    const changed = pathname !== previous.current
    previous.current = pathname
    const el = ref.current
    if (!changed || reduceMotion || !el) return

    // 保留原转场结束时的合成边界，避免半透明卡片采样到不同的背景层。
    el.style.filter = "blur(0px)"
    el.style.transform = "translateY(0)"
    const release = holdForegroundMotion(motionMs.route + 40)
    const enter = el.animate(
      [
        { opacity: 0.45, transform: "translateY(8px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { duration: motionMs.route, easing: easeOut },
    )
    const stop = () => {
      enter.cancel()
      release()
    }
    const finish = () => {
      document.removeEventListener("click", stop, true)
      release()
    }
    enter.onfinish = finish
    enter.oncancel = finish
    // 标签按钮位于顶栏，键盘激活也会派发 click。
    document.addEventListener("click", stop, { capture: true, once: true })
    return () => {
      finish()
      enter.cancel()
    }
  }, [pathname, reduceMotion])

  return (
    <div ref={ref} className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-4">
      {children}
    </div>
  )
}
