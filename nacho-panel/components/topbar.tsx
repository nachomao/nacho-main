"use client"

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { usePathname } from "next/navigation"
import { animate, motion, useMotionValue, useTransform } from "motion/react"
import { menuCloseMotion, menuOpenMotion, menuStill } from "@/lib/motion-timing"
import { cn } from "@/lib/utils"
import { useMotionPreference } from "@/lib/motion-preference"
import {
  Plus,
  X,
  Database,
  SquareTerminal,
  Sparkles,
  Dna,
  Search,
  DownloadCloud,
  FolderInput,
  ListChecks,
  CalendarPlus,
  ChevronDown,
  Monitor,
  Terminal,
  Pause,
  Play,
  Download,
  Trash2,
  RefreshCw,
  Settings2,
  Bell,
} from "lucide-react"
import { clientTabs, useClientTabs } from "./clients/clients-context"
import { useTopbarActions } from "./topbar/topbar-actions-context"
import { FilterMenu } from "./topbar/filter-menu"
import { usePlugins } from "./plugins/plugins-context"
import { useTasks } from "./tasks/tasks-context"
import { useLogs } from "./logs/logs-context"
import { useOnboarding } from "./onboarding/onboarding-context"
import { getAvatar } from "./onboarding/avatars"
import { PixelStardust } from "./pixel-stardust"
import { useServerData } from "@/components/server-data-context"
import Link from "next/link"
import { WindowControls } from "./topbar/window-controls"


/**
 * 顶栏插件功能区：导入插件 / 下载插件 / 批量安装。
 * 保持原插槽布局，路由就绪即显示真实功能键，隐藏时整组退出交互。
 */
function PluginsActions({ active }: { active: boolean }) {
  const ctx = usePlugins()
  const buttons = ctx
    ? [
        { key: "import", label: "导入插件", icon: <FolderInput className="h-5 w-5" />, onClick: ctx.openImport, accent: false },
        { key: "download", label: "下载插件", icon: <DownloadCloud className="h-5 w-5" />, onClick: ctx.openDownload, accent: false },
        {
          key: "batch",
          label: ctx.selectMode ? `批量安装（${ctx.selected.length}）` : "批量安装",
          icon: <ListChecks className="h-5 w-5" />,
          onClick: ctx.toggleSelectMode,
          accent: ctx.selectMode,
        },
      ]
    : []

  return (
    <span
      inert={!active}
      className="inline-flex overflow-hidden"
      style={{ maxWidth: active ? "560px" : "0px", marginRight: active ? undefined : "-1rem" }}
    >
      <div className="flex items-center gap-3">
        {buttons.map((b) => (
          <span key={b.key} className={active ? "motion-action" : undefined}>
            <button
              type="button"
              onClick={b.onClick}
              aria-hidden={!active}
              tabIndex={active ? 0 : -1}
              className={cn(
                "flex h-12 items-center gap-2 whitespace-nowrap rounded-full px-4 text-sm font-medium transition-all duration-150 ease-out hover:scale-[1.02] active:scale-95",
                b.accent
                  ? "bg-primary text-primary-foreground shadow-lg shadow-primary/25"
                  : "bg-surface text-foreground hover:bg-muted",
              )}
            >
              {b.icon}
              <span className="leading-none">{b.label}</span>
            </button>
          </span>
        ))}
      </div>
    </span>
  )
}

/* ---------- 顶栏「新建任务」：胶囊原位向下展开 ---------- */

const TASK_MENU_WIDTH = 208
const TASK_MENU_RADIUS = 24
const clamp01 = (value: number) => Math.min(1, Math.max(0, value))

/**
 * 顶栏计划任务功能区：「新建任务」胶囊（仅在计划任务页常驻，主色高亮）。
 * 点击后胶囊本体向下长成同一张卡片：顶部仍是蓝色胶囊作为标题行，
 * 下方直接衔接系统选项，不再另起一张浮层子卡片；收回时整卡缩回胶囊。
 * 展开与收回共用菜单进度；尺寸变化不推动同一行其它控件。
 */
function TasksActions({ active }: { active: boolean }) {
  const ctx = useTasks()
  const { reduceMotion } = useMotionPreference()
  const [menuOpen, setMenuOpen] = useState(false)
  const [engaged, setEngaged] = useState(false)
  // 胶囊自然宽度：展开期间锁进根节点宽度，卡片向右生长但不引发顶栏重排
  const [pillWidth, setPillWidth] = useState(0)

  const rootRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const pillWidthRef = useRef(0)
  const panelHeightRef = useRef(0)
  const controlRef = useRef<ReturnType<typeof animate> | null>(null)
  const generationRef = useRef(0)

  const progress = useMotionValue(0)
  // 参与几何计算的 ref 变化后递增，迫使派生尺寸重算
  const tick = useMotionValue(0)
  const bump = useCallback(() => tick.set(tick.get() + 1), [tick])

  // 收起时胶囊宽度为自身自然宽度，展开后从该宽度长到面板宽度
  const width = useTransform(() => {
    tick.get()
    const t = clamp01(progress.get())
    const from = pillWidthRef.current
    return from + (TASK_MENU_WIDTH - from) * t
  })
  // 胶囊底部圆角随展开进度拉平，与下方卡片无缝衔接
  const bottomRadius = useTransform(() => {
    tick.get()
    return TASK_MENU_RADIUS * (1 - Math.min(1, clamp01(progress.get()) / 0.18))
  })
  const panelHeight = useTransform(() => {
    tick.get()
    return panelHeightRef.current * clamp01(progress.get())
  })
  // 0 高度时不绘制阴影 / 边框，避免初始帧闪出一条细线
  const panelOpacity = useTransform(progress, [0, 0.04], [0, 1])

  useLayoutEffect(() => {
    if (!active) setMenuOpen(false)
  }, [active])

  // 未展开时跟踪胶囊自然宽度（字体加载、缩放、标签变化都会重新同步）
  useLayoutEffect(() => {
    if (engaged) return
    const el = triggerRef.current
    if (!el) return
    const sync = () => {
      pillWidthRef.current = el.offsetWidth
      setPillWidth(el.offsetWidth)
      bump()
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    return () => observer.disconnect()
  }, [engaged, bump])

  // 开合动画：展开平滑落位；收回平滑归位，结束时卸载面板
  useLayoutEffect(() => {
    if (!engaged) return
    const generation = ++generationRef.current
    const reduced = reduceMotion || !active
    controlRef.current?.stop()

    if (menuOpen) {
      panelHeightRef.current = contentRef.current?.offsetHeight ?? 0
      bump()
      controlRef.current = animate(progress, 1, reduced ? menuStill : menuOpenMotion)
      return
    }

    const collapse = animate(progress, 0, reduced ? menuStill : menuCloseMotion)
    controlRef.current = collapse
    void collapse.then(() => {
      if (generationRef.current === generation) setEngaged(false)
    })
  }, [active, engaged, menuOpen, reduceMotion, progress, bump])

  useEffect(
    () => () => {
      generationRef.current += 1
      controlRef.current?.stop()
    },
    [],
  )

  // 点击卡片外部关闭；Esc 收起并把焦点交还胶囊
  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setMenuOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      setMenuOpen(false)
      triggerRef.current?.focus({ preventScroll: true })
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    window.addEventListener("keydown", onKey, true)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true)
      window.removeEventListener("keydown", onKey, true)
    }
  }, [menuOpen])

  const toggleMenu = () => {
    if (!menuOpen) {
      if (!pillWidthRef.current) {
        const measured = triggerRef.current?.offsetWidth ?? 0
        pillWidthRef.current = measured
        setPillWidth(measured)
      }
      setEngaged(true)
    }
    setMenuOpen((open) => !open)
  }

  const options = [
    { os: "windows" as const, label: "Windows 任务", icon: Monitor },
    { os: "linux" as const, label: "Linux 任务", icon: Terminal },
  ]

  return (
    <span
      className={cn("relative inline-flex rounded-full", !engaged && "overflow-hidden")}
      style={{
        maxWidth: active ? "300px" : "0px",
        marginRight: active ? undefined : "-1rem",
      }}
      inert={!active}
    >
      <span
        ref={rootRef}
        className={cn("relative inline-flex h-12 rounded-full", engaged && "z-[60]", active && "motion-action")}
        style={{
          // 展开时锁定为胶囊宽度，蓝色标题行与深色选项卡向右溢出但不参与布局
          width: engaged && pillWidth ? `${pillWidth}px` : undefined,
        }}
      >
        <motion.button
          ref={triggerRef}
          type="button"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-hidden={!active}
          tabIndex={active ? 0 : -1}
          onClick={(e) => {
            e.stopPropagation()
            toggleMenu()
          }}
          className={cn(
            // 必须用显式 24px 圆角：rounded-full 的超大圆角与内联底部圆角混用会被浏览器整体缩放，产生蛋形变形
            "flex h-12 items-center gap-2 whitespace-nowrap rounded-[24px] bg-primary px-4 text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/25 outline-none transition-[background-color,box-shadow,transform] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring/50",
            engaged ? "absolute left-0 top-0 z-10" : "relative",
            !menuOpen && "hover:scale-[1.02] active:scale-95",
          )}
          style={
            engaged
              ? { width, borderBottomLeftRadius: bottomRadius, borderBottomRightRadius: bottomRadius }
              // 收起完成后交还自然宽度，字体或文案变化仍能重新测量
              : { width: "auto" }
          }
        >
          <CalendarPlus className="h-5 w-5 shrink-0" />
          <span className="leading-none">新建任务</span>
          <ChevronDown
            className={cn("ml-auto h-4 w-4 shrink-0 transition-transform duration-150", menuOpen && "rotate-180")}
          />
        </motion.button>

        {/* 与标题行共用同一张卡片的选项区：高度、宽度、圆角全部由同一开合进度驱动 */}
        {engaged && (
          <motion.div
            role="menu"
            aria-label="选择任务系统"
            aria-hidden={!menuOpen}
            inert={!menuOpen}
            className="absolute left-0 top-[calc(100%-1px)] z-0 overflow-hidden rounded-b-[24px] border-x border-b border-border/70 bg-card"
            style={{
              width,
              height: panelHeight,
              opacity: panelOpacity,
              boxShadow: "inset 0 1px 0 oklch(1 0 0 / 6%), 0 22px 48px -18px oklch(0 0 0 / 85%)",
            }}
          >
            <div ref={contentRef} className="flex flex-col gap-0.5 p-1.5">
              {options.map((o, i) => {
                const OptionIcon = o.icon
                return (
                  <motion.button
                    key={o.os}
                    role="menuitem"
                    type="button"
                    onClick={() => {
                      setMenuOpen(false)
                      ctx?.openCreate(o.os)
                    }}
                    initial={reduceMotion ? false : { opacity: 0, y: -6 }}
                    animate={{ opacity: menuOpen ? 1 : 0, y: menuOpen ? 0 : -6 }}
                    transition={{
                      duration: reduceMotion ? 0 : 0.18,
                      ease: [0.22, 1, 0.36, 1],
                      delay: menuOpen && !reduceMotion ? i * 0.025 : 0,
                    }}
                    className="flex w-full items-center gap-2.5 whitespace-nowrap rounded-xl px-3 py-2.5 text-left text-sm font-medium text-foreground transition-colors hover:bg-surface focus-visible:bg-surface focus-visible:outline-none"
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/12 text-primary">
                      <OptionIcon className="h-4 w-4" />
                    </span>
                    {o.label}
                  </motion.button>
                )
              })}
            </div>
          </motion.div>
        )}
      </span>
    </span>
  )
}

/**
 * 顶栏系统日志功能区：暂停/继续 / 导出 / 清空。
 * 到达路由时挂载真正的操作按钮，不回放上一页按钮。
 */
function LogsActions() {
  const ctx = useLogs()
  // 清空按钮的二次确认态：首次点击展开为「确认清空」胶囊，再次点击才真正清空
  const [confirmClear, setConfirmClear] = useState(false)

  // 展开确认后若 3.5s 内无操作则自动收起，避免误触后一直停留
  useEffect(() => {
    if (!confirmClear) return
    const t = setTimeout(() => setConfirmClear(false), 3500)
    return () => clearTimeout(t)
  }, [confirmClear])

  const live = ctx?.live ?? true
  const buttons = ctx
    ? [
        {
          key: "toggle",
          label: live ? "实时跟随中" : "已暂停",
          icon: live ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />,
          onClick: ctx.toggleLive,
          accent: live,
        },
        {
          key: "export",
          label: "导出",
          icon: <Download className="h-5 w-5" />,
          onClick: ctx.exportLogs,
          accent: false,
        },
      ]
    : []

  const handleClear = () => {
    if (!confirmClear) {
      setConfirmClear(true) // 首次点击：展开确认胶囊
      return
    }
    ctx?.clearLogs() // 再次点击：执行清空
    setConfirmClear(false)
  }

  return (
    <div className="flex items-center gap-3">
      {buttons.map((b) => (
        <Reveal key={b.key}>
          <button
            type="button"
            onClick={b.onClick}
            className={cn(
              "flex h-12 items-center gap-2 whitespace-nowrap rounded-full px-4 text-sm font-medium transition-all duration-150 ease-out hover:scale-[1.02] active:scale-95",
              b.accent
                ? "bg-primary text-primary-foreground shadow-lg shadow-primary/25"
                : "bg-surface text-foreground hover:bg-muted",
            )}
          >
            {b.icon}
            <span className="leading-none">{b.label}</span>
          </button>
        </Reveal>
      ))}

      {/* 清空按钮：图标锚定在左，点击后按钮自身宽度增长、向右扩展成胶囊并显示「确认清空」。
          在流内布局（非绝对定位），扩展时占用右侧空白，不会覆盖相邻的导出按钮。 */}
      <Reveal>
        <button
          type="button"
          onClick={handleClear}
          onBlur={() => setConfirmClear(false)}
          aria-label={confirmClear ? "确认清空日志" : "清空日志"}
          className={cn(
            // 图标左边缘用固定的 pl-[14px] 锚定：圆形按钮宽 48px、图标 20px，
            // 14+10=24 恰为半径，收起态图标居中；展开态沿用同一 pl，图标位置完全不动，
            // 仅文字向右伸缩，避免收回时图标左移再归位的跳动
            "flex h-12 items-center overflow-hidden whitespace-nowrap rounded-full pl-[14px] text-sm font-medium transition-all duration-150 ease-out active:scale-95",
            confirmClear
              ? "gap-2 bg-negative pr-4 text-primary-foreground shadow-lg shadow-negative/25"
              : "gap-0 bg-surface pr-[14px] text-foreground hover:bg-negative/15 hover:text-negative",
          )}
          // 用显式数值 width（而非 w-12 的 auto）使展开/收回两个方向都能平滑动画；
          // 展开宽度贴合内容（图标+间距+四字+左右内边距），避免右侧留白
          style={{ width: confirmClear ? "7.75rem" : "3rem" }}
        >
          <Trash2 className="h-5 w-5 shrink-0" />
          {/* 未确认时文字宽度收为 0，避免占位把图标挤出 w-12 圆形按钮而被裁剪 */}
          <span
            className="overflow-hidden leading-none transition-all duration-200"
            style={{ maxWidth: confirmClear ? "6rem" : "0px", opacity: confirmClear ? 1 : 0 }}
          >
            确认清空
          </span>
        </button>
      </Reveal>
    </div>
  )
}

function ExpandableLabel({ expanded, children, className }: { expanded: boolean; children: string; className?: string }) {
  const labelRef = useRef<HTMLSpanElement>(null)
  const [labelWidth, setLabelWidth] = useState(0)

  useLayoutEffect(() => {
    const label = labelRef.current
    if (!label) return

    const updateWidth = () => setLabelWidth(Math.ceil(label.getBoundingClientRect().width))
    updateWidth()

    const resizeObserver = new ResizeObserver(updateWidth)
    resizeObserver.observe(label)
    return () => resizeObserver.disconnect()
  }, [children])

  return (
    <span
      aria-hidden="true"
      className={cn(
        "shrink-0 overflow-hidden whitespace-nowrap text-sm font-medium leading-none motion-label",
        expanded ? "ml-1.5 opacity-100 blur-0" : "ml-0 opacity-0 blur-[2px]",
        className,
      )}
      style={{ width: expanded ? (labelWidth ? `${labelWidth}px` : "auto") : "0px" }}
    >
      <span ref={labelRef} className="inline-block">
        {children}
      </span>
    </span>
  )
}

function IconButton({
  children,
  label,
  expandLabel,
  onClick,
  badge,
  compact,
}: {
  children: React.ReactNode
  label: string
  /** 悬浮或键盘聚焦时向右匀速展开显示的文字 */
  expandLabel?: string
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void
  /** 右上角角标：数字显示计数气泡，true 显示小圆点 */
  badge?: number | boolean
  /** 窄屏右侧工具栏只保留图标 */
  compact?: boolean
}) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const expanded = hovered || focused

  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={cn(
        "relative flex h-12 items-center justify-start rounded-full bg-surface px-3.5 text-foreground transition-colors duration-150 ease-out hover:bg-muted",
        compact && "shrink-0 max-md:h-10 max-md:px-2.5",
      )}
    >
      {/* 角标：未读计数气泡或激活小圆点 */}
      {typeof badge === "number" && badge > 0 && (
        <span className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-negative px-1 text-[10px] font-semibold leading-none text-primary-foreground">
          {badge > 9 ? "9+" : badge}
        </span>
      )}
      {badge === true && <span className="absolute right-1 top-1 h-2.5 w-2.5 rounded-full bg-primary" />}
      <span className="flex h-5 w-5 shrink-0 items-center justify-center">{children}</span>
      {expandLabel && (
        <ExpandableLabel expanded={expanded} className={compact ? "max-md:hidden" : undefined}>
          {expandLabel}
        </ExpandableLabel>
      )}
    </button>
  )
}

/** 顶栏开发者预览标识：提示当前使用内置演示数据，点击回到连接设置。 */
function DeveloperPreviewBadge() {
  const { developerPreview } = useServerData()
  if (!developerPreview) return null
  return (
    <Link
      href="/settings?tab=connection"
      title="开发者预览模式：使用内置演示数据，不连接真实服务端"
      className="flex size-10 shrink-0 items-center justify-center rounded-full border border-primary/40 bg-primary/10 text-sm font-medium text-primary transition-colors hover:bg-primary/15 md:h-12 md:w-auto md:gap-2 md:px-4"
    >
      <Sparkles className="h-4 w-4" aria-hidden="true" />
      <span className="sr-only whitespace-nowrap md:not-sr-only">开发者预览</span>
    </Link>
  )
}

/** 顶栏通知入口：正常状态只展示完整的铃铛图标；断线时展开连接提示。 */
function NotificationIsland({ onOpen }: { onOpen?: () => void }) {
  const { error, refreshing, refresh } = useServerData()
  const expanded = Boolean(error)

  return (
    <div
      role={expanded ? "alert" : undefined}
      data-notification-state={expanded ? "error" : "idle"}
      aria-live="polite"
      className={cn(
        "relative flex h-10 flex-row-reverse items-center overflow-hidden rounded-full border transition-[flex-basis,min-width,background-color,border-color,box-shadow] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none md:h-13",
        // 下限为铃铛、重连、设置三枚按钮加间距与描边，收窄时只截断文案。
        expanded ? "min-w-30 basis-[27rem] border-negative/35 bg-card/95 shadow-xl shadow-negative/10 md:min-w-33" : "min-w-0 basis-10 border-transparent bg-surface md:basis-13",
      )}
    >
      <button
        type="button"
        onClick={expanded ? undefined : onOpen}
        className={cn(
          "relative z-10 flex size-10 shrink-0 items-center justify-center rounded-full transition-colors duration-150 md:size-13",
          expanded ? "text-negative" : "text-foreground",
        )}
        aria-label={expanded ? "服务端连接已断开" : "通知中心"}
      >
        <Bell className="size-5" strokeWidth={2} aria-hidden="true" />
      </button>

      {/* 文案先让出空间；铃铛、重连和设置的点击区不参与收缩。 */}
      <div
        aria-hidden={!expanded}
        className={cn("w-0 min-w-0 flex-1 overflow-hidden transition-[opacity,transform,filter] duration-200 motion-reduce:transition-none", expanded ? "translate-x-0 opacity-100 blur-0" : "-translate-x-2 opacity-0 blur-sm")}
      >
        <div className="pl-[1.125rem] pr-1" title={error ?? undefined}>
          <p className="truncate text-[13px] font-semibold text-foreground">服务端连接已断开</p>
          <p className="truncate text-xs text-muted-foreground">{error}</p>
        </div>
      </div>

      {expanded && (
        <div className="flex shrink-0 items-center gap-0.5 pr-1">
          <button type="button" onClick={() => void refresh()} disabled={refreshing} className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground hover:bg-surface hover:text-foreground disabled:opacity-50" aria-label="重新连接">
            <RefreshCw className={cn("h-4 w-4", refreshing && "animate-spin")} />
          </button>
          <Link href="/settings?tab=connection" className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground hover:bg-surface hover:text-foreground" aria-label="连接设置">
            <Settings2 className="h-4 w-4" />
          </Link>
        </div>
      )}
    </div>
  )
}

/** 按当前时段返回问候语：凌晨/早上/中午/下午/晚上 */
function getGreeting(): string {
  const h = new Date().getHours()
  if (h < 5) return "凌晨好"
  if (h < 11) return "早上好"
  if (h < 13) return "中午好"
  if (h < 18) return "下午好"
  return "晚上好"
}

/**
 * 顶栏左侧始终保留的代币胶囊（logo + 用户气泡），用户名沿用引导注册的称呼。
 * 首次进入界面时依次播放入场动效：
 * 1) 整体从圆形（仅头像）横向展开成胶囊形状；
 * 2) 右侧 X 符号顺势旋转一整圈；
 * 3) 问候语与用户名模糊渐显浮现（时段问候：早上好 / 下午好 / 晚上好…）。
 */
function TokenPill() {
  const { userName, avatarId, customAvatar, phase } = useOnboarding()
  const avatar = getAvatar(avatarId)
  const isCustom = avatarId === "custom" && !!customAvatar
  const [greeting, setGreeting] = useState("你好")
  const [shown, setShown] = useState(false)

  // 引导覆盖层始终盖在主界面之上：待其完全渐隐离场、主界面彻底进来（phase === "done"）之后，
  // 才播放圆形展开成胶囊 / X 旋转 / 问候语渐显的入场动效，确保动画在界面完全进来时才开始。
  const revealed = phase === "done"

  useEffect(() => {
    if (!revealed) return
    setGreeting(getGreeting())
    const raf = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(raf)
  }, [revealed])

  return (
    <div
      className="flex items-center rounded-full border border-border bg-surface p-1.5"
      style={{
        // 折叠时右侧内边距归零，容器收成一个正圆；展开时补足右内边距，成为胶囊
        paddingRight: shown ? 16 : 6,
        transition: "padding-right 420ms cubic-bezier(0.22,1,0.36,1)",
      }}
    >
      {/* 头像：始终可见，作为圆形本体 */}
      <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full">
        {isCustom ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={customAvatar! || "/placeholder.svg"} alt="用户头像" className="h-full w-full object-cover" />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={avatar.src || "/placeholder.svg"} alt="用户头像" className="size-[82%] object-contain" />
        )}
      </div>

      {/* 右侧内容区：以 grid 列宽 0fr→1fr 从头像右侧横向展开，形成圆→胶囊的拉伸 */}
      <div
        className="grid"
        style={{
          // 必须用 minmax(0, …)：fr 轨道默认最小尺寸为 auto(min-content)，
          // 会残留内容最小宽度导致折叠时右侧多出一块，minmax 强制最小为 0 才能收成正圆
          gridTemplateColumns: shown ? "minmax(0, 1fr)" : "minmax(0, 0fr)",
          transition: "grid-template-columns 420ms cubic-bezier(0.22,1,0.36,1)",
        }}
      >
        <div className="flex min-w-0 items-center gap-2 overflow-hidden pl-2">
          <div className="leading-tight">
            {/* 用户名：展开后模糊渐显 */}
            <p
              className="whitespace-nowrap text-sm font-semibold"
              style={{
                opacity: shown ? 1 : 0,
                filter: shown ? "blur(0px)" : "blur(2px)",
                transition: "opacity 260ms ease-out, filter 260ms ease-out",
                transitionDelay: shown ? "80ms" : "0ms",
              }}
            >
              {userName}
            </p>
            {/* 问候语：最后模糊渐显 */}
            <p
              className="whitespace-nowrap text-xs text-muted-foreground"
              style={{
                opacity: shown ? 1 : 0,
                filter: shown ? "blur(0px)" : "blur(2px)",
                transition: "opacity 260ms ease-out, filter 260ms ease-out",
                transitionDelay: shown ? "120ms" : "0ms",
              }}
            >
              {greeting}
            </p>
          </div>
          <button
            aria-label="移除"
            className="ml-1 shrink-0 text-muted-foreground transition-colors hover:text-foreground"
            style={{
              // X 在展开后顺势旋转一整圈就位
              transform: shown ? "rotate(360deg)" : "rotate(0deg)",
              transition: "transform 360ms cubic-bezier(0.22,1,0.36,1)",
              transitionDelay: shown ? "70ms" : "0ms",
            }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  )
}

/** 只在动作组首次挂载时播放，不推迟可点击时间。 */
function Reveal({ className, children }: { className?: string; children: React.ReactNode }) {
  return <span className={cn("inline-flex motion-action", className)}>{children}</span>
}

function HomeActions() {
  const actions = useTopbarActions()
  return (
    <>
      <Reveal>
        <button
          aria-label="添加客户端"
          onClick={actions?.openAdd}
          className="flex h-14 w-14 items-center justify-center rounded-full border border-border text-foreground transition-colors hover:bg-surface"
        >
          <Plus className="h-5 w-5" />
        </button>
      </Reveal>

      <div className="flex items-center gap-3">
        {/* 筛选按钮本体会原位长成筛选卡片；提升 Reveal 层级，避免被同排按钮的 transform 叠在后面 */}
        <Reveal className="relative z-20">
          <FilterMenu />
        </Reveal>
        <Reveal>
          <IconButton label="数据库管理" expandLabel="数据库管理">
            <Database className="h-5 w-5 text-primary" />
          </IconButton>
        </Reveal>
        <Reveal>
          <IconButton label="远程终端" expandLabel="远程终端" onClick={actions?.openTerminal}>
            <SquareTerminal className="h-5 w-5" />
          </IconButton>
        </Reveal>
      </div>

    </>
  )
}

/** 客户端页的标签按钮：图标常驻，激活或悬浮时标签模糊渐显展开（继承「数据库管理」按钮动效） */
function TopbarTab({
  tab,
  isActive,
  onSelect,
}: {
  tab: (typeof clientTabs)[number]
  isActive: boolean
  onSelect: () => void
}) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const expanded = isActive || hovered || focused
  const Icon = tab.icon

  return (
    <button
      type="button"
      aria-label={tab.label}
      onClick={onSelect}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      aria-current={isActive ? "true" : undefined}
      className={cn(
        "motion-action flex h-12 items-center justify-start rounded-full px-3.5 transition-colors",
        isActive
          ? "bg-primary text-primary-foreground shadow-lg shadow-primary/25"
          : "border border-border bg-surface/70 text-foreground hover:bg-muted",
      )}
    >
      <span className="flex h-5 w-5 shrink-0 items-center justify-center">
        <Icon className="h-5 w-5" />
      </span>
      <ExpandableLabel expanded={expanded}>{tab.label}</ExpandableLabel>
    </button>
  )
}

/** 客户端页只渲染一组真实标签；离开时不重建副本，返回时沿用实际选中项。 */
function ClientsActions() {
  const ctx = useClientTabs()
  return (
    <div className="flex flex-wrap items-center gap-2">
      {clientTabs.map((t, i) => (
        <TopbarTab
          key={t.id}
          tab={t}
          isActive={ctx?.active === i}
          onSelect={() => ctx?.select(i)}
        />
      ))}
    </div>
  )
}

/**
 * AI Mode 入口按钮：悬浮时按钮内浮现 LED 像素星芒（PixelStardust）。
 * 星光围绕指针聚集、随指针游走，偶有像素爆闪成白色星光——
 * 配合原有的图标旋转，营造「星尘被唤醒」的入口氛围。
 */
function AIModeButton({ onClick }: { onClick?: (trigger?: HTMLElement | React.MouseEvent<HTMLElement>) => void }) {
  const [hovered, setHovered] = useState(false)
  const { reduceMotion } = useMotionPreference()

  return (
    <button
      type="button"
      onClick={(e) => onClick?.(e.currentTarget)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="group relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-surface transition-all duration-150 hover:border-primary/45 hover:shadow-[0_0_24px_-8px_var(--primary)] active:scale-95 md:ml-1 md:h-12 md:w-auto md:gap-2 md:px-4.5"
    >
      {/* 悬浮像素星芒：LED 点阵随指针点亮 */}
      <PixelStardust active={hovered && !reduceMotion} />
      <Dna className="relative h-4.5 w-4.5 text-primary transition-transform duration-200 ease-out group-hover:rotate-90 group-active:rotate-180" />
      <span className="sr-only whitespace-nowrap text-sm font-medium md:not-sr-only md:relative">AI Mode</span>
    </button>
  )
}

export function Topbar() {
  const actions = useTopbarActions()
  const pathname = usePathname()
  const onClients = !!pathname && pathname.startsWith("/clients")
  // 插件功能区仅在「插件管理」页面常驻
  const onPlugins = !!pathname && pathname.startsWith("/plugins")
  // 新建任务功能区仅在「计划任务」页面常驻
  const onTasks = !!pathname && pathname.startsWith("/tasks")
  // 系统日志功能区仅在「系统日志」页面常驻
  const onLogs = !!pathname && pathname.startsWith("/logs")
  return (
    // 固定 min-h-14：无论首页（含 h-14 加号）还是客户端页（h-12 标签），
    // 行高都锁定为 56px，避免切换时 items-center 基线变化导致顶栏整体上移。
    <header className="electron-drag-region flex min-h-14 flex-col items-start gap-x-4 gap-y-2 min-[60rem]:flex-row">
      <div className="flex min-h-14 min-w-0 max-w-full flex-wrap items-center gap-4">
      <TokenPill />
      <PluginsActions active={onPlugins} />
      <TasksActions active={onTasks} />
      {/* 相同功能区跨路由复用，只有真实动作组发生变化时才揭示。 */}
      {onClients ? (
        <ClientsActions />
      ) : onLogs ? (
        <LogsActions />
      ) : onPlugins || onTasks ? null : (
        <HomeActions />
      )}
      </div>

      {/* 右侧占用左侧之外的剩余宽度。空白仍可拖动窗口；空间用完后，通知胶囊跟随相邻按钮逐帧让位。 */}
      <div className="ml-auto flex min-h-14 w-full min-w-min items-center justify-end gap-1 max-[24.25rem]:min-w-0 max-[24.25rem]:flex-wrap md:gap-4 min-[60rem]:w-auto min-[60rem]:flex-1">
        <DeveloperPreviewBadge />
        <NotificationIsland onOpen={actions?.openNotices} />
        <IconButton label="全局搜索" expandLabel="Ctrl K" onClick={actions?.openSearch} compact>
          <Search className="h-5 w-5" />
        </IconButton>

        {/* AI Mode 入口：自然语言操作所有客户端 */}
        <AIModeButton onClick={actions?.openAI} />

        {/* 窗口控制：缩小 / 最大化 / 关闭（桌面壳调用原生接口，浏览器降级为全屏切换） */}
        <WindowControls />
      </div>

    </header>
  )
}

