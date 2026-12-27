"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { X } from "lucide-react"
import { holdForegroundMotion } from "@/lib/foreground-motion"

import { useMotionPreference } from "@/lib/motion-preference"
import { motionMs } from "@/lib/motion-timing"

/**
 * 高度动画容器：用 ResizeObserver 监听内容自然高度，
 * 内容增减（如终端输出、会话重置）时外层高度平滑过渡而非瞬间跳变。
 * 首次测量不做动画，避免入场时从 0 展开。
 */
function AnimatedHeight({ maxHeight, children }: { maxHeight: string; children: React.ReactNode }) {
  const innerRef = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState<number | null>(null)
  const readyRef = useRef(false)

  useLayoutEffect(() => {
    const el = innerRef.current
    if (!el) return
    // 首次同步测量：直接定高，不触发过渡
    setHeight(el.offsetHeight)
    const raf = requestAnimationFrame(() => {
      readyRef.current = true
    })
    const ro = new ResizeObserver(() => setHeight(el.offsetHeight))
    ro.observe(el)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [])

  return (
    <div
      className="w-full overflow-hidden"
      style={{
        height: height ?? "auto",
        transition: readyRef.current ? "height var(--motion-tab) var(--motion-ease)" : "none",
      }}
    >
      {/* 内层按内容自然定高（受同样的 max-height 约束），内部滚动逻辑不受影响 */}
      <div ref={innerRef} className="flex w-full flex-col" style={{ maxHeight }}>
        {children}
      </div>
    </div>
  )
}

/** 入场由 @starting-style 启动，反向时从当前位置继续。退场层立即退出交互。 */
export function useOverlayTransition(open: boolean, onClose?: () => void) {
  const { reduceMotion } = useMotionPreference()
  const [retained, setRetained] = useState(false)
  const mounted = open || (retained && !reduceMotion)

  useLayoutEffect(() => {
    if (!open) return
    setRetained(true)
    const trigger = document.activeElement
    return () => {
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [open])

  useLayoutEffect(() => {
    if (open) return
    if (!retained) return
    if (reduceMotion) {
      setRetained(false)
      return
    }
    const timer = window.setTimeout(() => setRetained(false), motionMs.overlayOut)
    return () => window.clearTimeout(timer)
  }, [open, retained, reduceMotion])

  useEffect(() => {
    if (!open || !onClose) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing && !e.defaultPrevented) onClose()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open, onClose])

  useLayoutEffect(() => {
    if (!mounted || reduceMotion) return
    const overlayTransitionMs = open ? motionMs.overlayIn : motionMs.overlayOut
    return holdForegroundMotion(overlayTransitionMs + 40)
  }, [mounted, open, reduceMotion])

  return mounted
}

/** 居中模态外壳：Portal 到 body，含遮罩与缩放入退场动效 */
export function ModalShell({
  open,
  onClose,
  label,
  maxWidth = "max-w-2xl",
  align = "center",
  children,
}: {
  open: boolean
  onClose: () => void
  label: string
  maxWidth?: string
  /** center: 垂直居中；top: 靠上（命令面板样式） */
  align?: "center" | "top"
  children: React.ReactNode
}) {
  const mounted = useOverlayTransition(open, onClose)
  if (!mounted || typeof document === "undefined") return null

  return createPortal(
    <div
      data-overlay={open ? "open" : "closed"}
      inert={!open}
      className={
        align === "top"
          ? "fixed inset-0 z-50 flex items-start justify-center p-4 pt-[12vh] sm:p-6 sm:pt-[14vh]"
          : "fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
      }
    >
      <button
        aria-label="关闭"
        onClick={onClose}
        className="fixed inset-0 bg-background/70 backdrop-blur-sm"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={`card-glow relative z-10 w-full ${maxWidth} overflow-hidden rounded-3xl bg-card`}
      >
        <AnimatedHeight maxHeight="calc(100dvh - 2rem)">{children}</AnimatedHeight>
      </div>
    </div>,
    document.body,
  )
}

/** 右侧抽屉外壳：Portal 到 body，自右向左滑入（通知中心样式） */
export function DrawerShell({
  open,
  onClose,
  label,
  children,
}: {
  open: boolean
  onClose: () => void
  label: string
  children: React.ReactNode
}) {
  const mounted = useOverlayTransition(open, onClose)
  if (!mounted || typeof document === "undefined") return null

  return createPortal(
    <div data-overlay={open ? "open" : "closed"} inert={!open} className="fixed inset-0 z-50 flex justify-end">
      <button
        aria-label="关闭"
        onClick={onClose}
        className="fixed inset-0 bg-background/60 backdrop-blur-sm"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className="card-glow relative z-10 m-3 flex w-full max-w-md flex-col overflow-hidden rounded-3xl bg-card sm:m-4"
      >
        {children}
      </aside>
    </div>,
    document.body,
  )
}

/** 弹层通用头部：图标 + 标题 + 描述 + 关闭键 */
export function OverlayHeader({
  icon,
  title,
  desc,
  onClose,
  extra,
}: {
  icon: React.ReactNode
  title: string
  desc: string
  onClose: () => void
  extra?: React.ReactNode
}) {
  return (
    <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border p-5 sm:p-6">
      <div className="flex items-start gap-3">
        {/* 头部图标统一为无底色描边样式 */}
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-border text-foreground">
          {icon}
        </span>
        <div>
          <h2 className="text-lg font-semibold">{title}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{desc}</p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        {extra}
        <button
          aria-label="关闭"
          onClick={onClose}
          className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="h-5 w-5" />
        </button>
      </div>
    </div>
  )
}
