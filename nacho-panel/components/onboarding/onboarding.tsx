"use client"

import { useCallback, useEffect, useState } from "react"
import { useOnboarding } from "./onboarding-context"
import { IntroLogo } from "./intro-logo"
import { NameRegister } from "./name-register"
import { ServerRegister } from "./server-register"
import { AuthRegister } from "./auth-register"
import { LockScreen } from "./lock-screen"
import { CredentialRecovery } from "./credential-recovery"

const EASE = "cubic-bezier(0.32, 0.72, 0.24, 1)"

/**
 * 首次进入引导覆盖层，串联四段流程：
 * 品牌开场（N 描边 + Nacho Panel 组排）→ 用户名注册 → 服务端注册 → 登录方式注册，
 * 完成后以模糊渐隐的方式原地离场，露出下方主页。
 * 若处于退出登录状态（locked），则跳过完整流程，直接显示锁屏。
 * 本地部署的真实安装进度由 ServerRegister 内嵌的 LocalControlServerManager 完成，
 * 确认后直接进入登录方式注册，不再叠加额外的模拟终端页。
 */
export function Onboarding() {
  const { phase, startUnlock, enterDeveloperPreview } = useOnboarding()
  const [step, setStep] = useState<"logo" | "name" | "server" | "auth">("logo")
  // 进入 locked 后固定走锁屏分支，unlocking 期间也保持渲染锁屏直至卸载
  const [lockFlow, setLockFlow] = useState(false)

  useEffect(() => {
    if (phase === "locked") setLockFlow(true)
  }, [phase])

  const toName = useCallback(() => setStep("name"), [])
  const toServer = useCallback(() => setStep("server"), [])
  const toAuth = useCallback(() => setStep("auth"), [])

  if (phase === "done") return null
  if (phase === "recovery") return (
    <div role="dialog" aria-modal="true" aria-label="NachoPanel 凭据恢复" className="fixed inset-0 z-[100] bg-background">
      <CredentialRecovery />
    </div>
  )

  const unlocking = phase === "unlocking"

  return (
    <div
      inert={unlocking}
      aria-label={lockFlow ? "NachoPanel 锁屏" : "NachoPanel 初始化引导"}
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[100] bg-background"
      style={{
        // 离场：原地模糊渐隐（不做上滑位移），下方主页的浮现动效保持不变
        opacity: unlocking ? 0 : 1,
        filter: unlocking ? "blur(2px)" : "blur(0px)",
        transition: `opacity var(--motion-out) ${EASE}, filter var(--motion-out) ${EASE}`,
        pointerEvents: unlocking ? "none" : "auto",
        overflow: "hidden",
      }}
    >
      {lockFlow ? (
        <LockScreen />
      ) : (
        <>
          {step === "logo" && <IntroLogo onDone={toName} />}
          {step === "name" && <NameRegister onDone={toServer} />}
          {step === "server" && <ServerRegister onDone={toAuth} onDeveloperPreview={enterDeveloperPreview} />}
          {step === "auth" && <AuthRegister onDone={startUnlock} />}
        </>
      )}
    </div>
  )
}
