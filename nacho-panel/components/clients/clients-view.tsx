"use client"

import { useState } from "react"
import { clientTabs, useClientTabs } from "./clients-context"

export function ClientsView() {
  const ctx = useClientTabs()
  // 仅用户在本页面切换标签时入场，首次挂载、返回页面和数据刷新不重播。
  const [initialRevision] = useState(ctx?.revision)
  if (!ctx) return null

  const { active, direction, revision } = ctx
  const ActivePanel = clientTabs[active].Panel
  const enterClass = revision === initialRevision ? "" : direction === 1 ? "animate-panel-enter" : "animate-panel-enter-down"

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div key={active} className={`${enterClass} absolute inset-0`}>
          <ActivePanel />
        </div>
      </div>
    </div>
  )
}
