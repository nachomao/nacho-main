/** 仅用于视觉过渡，不参与请求超时、轮询或确认逻辑。单位为毫秒。 */
export const motionMs = {
  press: 130,
  tab: 220,
  overlayIn: 250,
  overlayOut: 200,
  route: 360,
  entrance: 420,
  update: 260,
} as const

export const easeOut = "cubic-bezier(0.22, 1, 0.36, 1)"

// Motion 使用秒；定长过渡从当前进度反向，不等待弹簧长尾才卸载菜单。
export const menuOpenMotion = { duration: motionMs.overlayIn / 1000, ease: [0.22, 1, 0.36, 1] } as const
export const menuCloseMotion = { duration: motionMs.overlayOut / 1000, ease: "easeOut" } as const
export const menuStill = { duration: 0 } as const

/** CSS 与 JS 使用同一时长表，弹层退出动画与卸载计时同步。 */
export const motionCss = {
  "--motion-press": `${motionMs.press}ms`,
  "--motion-tab": `${motionMs.tab}ms`,
  "--motion-in": `${motionMs.overlayIn}ms`,
  "--motion-out": `${motionMs.overlayOut}ms`,
  "--motion-enter": `${motionMs.entrance}ms`,
  "--motion-update": `${motionMs.update}ms`,
  "--motion-ease": easeOut,
}
