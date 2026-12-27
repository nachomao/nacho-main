"use client"

import { createContext, useContext, useState } from "react"
import { FolderPlus, LayoutGrid, MonitorDown, MonitorSmartphone, RefreshCw } from "lucide-react"
import { AddClientPanel, AddGroupPanel, ClientUpdatePanel, ClientsPanel } from "./panels"
import { ExtensionsPanel } from "./extensions-panel"

export const clientTabs = [
  { id: "clients", label: "客户端", icon: MonitorSmartphone, Panel: ClientsPanel },
  { id: "add-client", label: "安装客户端", icon: MonitorDown, Panel: AddClientPanel },
  { id: "add-group", label: "添加分组", icon: FolderPlus, Panel: AddGroupPanel },
  { id: "update", label: "客户端更新", icon: RefreshCw, Panel: ClientUpdatePanel },
  { id: "extensions", label: "批量操作", icon: LayoutGrid, Panel: ExtensionsPanel },
]

type ClientTabsCtx = {
  active: number
  direction: 1 | -1
  revision: number
  select: (i: number) => void
}

const ClientTabsContext = createContext<ClientTabsCtx | null>(null)

export function ClientTabsProvider({ children }: { children: React.ReactNode }) {
  const [tab, setTab] = useState({ active: 0, direction: 1 as 1 | -1, revision: 0 })

  const select = (i: number) => {
    setTab((prev) => i === prev.active ? prev : {
      active: i,
      direction: i > prev.active ? 1 : -1,
      revision: prev.revision + 1,
    })
  }

  return (
    <ClientTabsContext.Provider value={{ ...tab, select }}>
      {children}
    </ClientTabsContext.Provider>
  )
}

export function useClientTabs() {
  return useContext(ClientTabsContext)
}
