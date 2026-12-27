import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { motionCss, motionMs } from "../lib/motion-timing"

const read = (file: string) => readFileSync(new URL("../components/" + file + ".tsx", import.meta.url), "utf8")
const source = read("topbar")
const context = read("clients/clients-context")
const view = read("clients/clients-view")
const clients = source.slice(source.indexOf("function ClientsActions("), source.indexOf("function AIModeButton("))
const home = source.slice(source.indexOf("function HomeActions("), source.indexOf("function TopbarTab("))

test("客户端真实标签首帧即挂载，选中和点击均使用持久化的同一上下文", () => {
  assert.match(clients, /useClientTabs\(\)/)
  assert.match(clients, /clientTabs\.map\(\(t, i\)/)
  assert.match(clients, /isActive=\{ctx\?\.active === i\}/)
  assert.match(clients, /onSelect=\{\(\) => ctx\?\.select\(i\)\}/)
  assert.match(source, /aria-current=\{isActive \? "true" : undefined\}/)
  assert.match(source, /const expanded = isActive \|\| hovered \|\| focused/)
  assert.doesNotMatch(clients, /isFirst|stage|setTimeout|requestAnimationFrame|delay=/)
  assert.match(read("app-shell"), /<ClientTabsProvider>[\s\S]*<Topbar \/>[\s\S]*<PageTransition>/)
})

test("离开客户端没有首项回闪、胶囊回放或旧遮罩；同组首页操作不重新挂载", () => {
  assert.match(home, /onClick=\{actions\?\.openAdd\}/)
  assert.match(source, /<HomeActions \/>/)
  assert.doesNotMatch(home, /clientTabs|isFirst|setStage|setTimeout|exitWidths/)
  assert.doesNotMatch(source, /mergeBtns|setStage|setTabsIn|setKeysIn/)
  const route = read("page-transition")
  assert.doesNotMatch(route, /innerHTML|cloneNode|appendChild|blur\((?!0px\))/)
  assert.match(route, /enter\.cancel\(\)/)
  assert.match(route, /document\.removeEventListener\("click", stop, true\)/)
})

test("展开宽度绘制前实测，首帧保持自然宽度，未选中标签不被强制写成圆形宽度", () => {
  const label = source.slice(source.indexOf("function ExpandableLabel"), source.indexOf("function IconButton"))
  assert.match(label, /useLayoutEffect\(/)
  assert.match(label, /getBoundingClientRect\(\)\.width/)
  assert.match(label, /width: expanded \? \(labelWidth \?.* : "auto"\) : "0px"/)
  assert.doesNotMatch(clients, /width:|3rem|48px/)
})

test("连续切换只保留最后面板，不因轮询重播，不再挂载上一面板或延时清理", () => {
  assert.match(context, /setTab\(\(prev\) => i === prev\.active \? prev/)
  assert.match(context, /active: i,[\s\S]*revision: prev\.revision \+ 1/)
  assert.match(view, /revision === initialRevision \? ""/)
  assert.match(view, /key=\{active\}/)
  assert.equal(view.match(/<ActivePanel \/>/g)?.length, 1)
  assert.doesNotMatch(context + view, /setTimeout|setExiting|ExitingPanel|exitClass/)
})

test("顶栏日志保留真实二次确认和原有超时，动画时长不影响操作", () => {
  const logs = source.slice(source.indexOf("function LogsActions("), source.indexOf("function ExpandableLabel("))
  assert.match(logs, /if \(!confirmClear\)[\s\S]+setConfirmClear\(true\)[\s\S]+return[\s\S]+ctx\?\.clearLogs\(\)/)
  assert.match(logs, /setTimeout\(\(\) => setConfirmClear\(false\), 3500\)/)
  assert.equal(logs.match(/setTimeout\(/g)?.length, 1)
})

test("公共动效在约定范围内，CSS 和卸载计时共用同一数值", () => {
  const ranges = {
    press: [100, 150], tab: [180, 260], overlayIn: [200, 300], overlayOut: [200, 300],
    route: [300, 450], entrance: [400, 600], update: [200, 350],
  }
  for (const key of Object.keys(ranges) as Array<keyof typeof ranges>) {
    const [min, max] = ranges[key]
    assert.ok(motionMs[key] >= min && motionMs[key] <= max, key)
  }
  assert.equal(motionCss["--motion-out"], motionMs.overlayOut + "ms")
  const overlay = read("topbar/overlay")
  assert.match(overlay, /const mounted = open \|\| \(retained && !reduceMotion\)/)
  assert.match(overlay, /setRetained\(false\), motionMs\.overlayOut/)
  assert.match(overlay, /return \(\) => window\.clearTimeout\(timer\)/)
  assert.match(overlay, /inert=\{!open\}/)
  assert.match(overlay, /trigger\.focus\(\{ preventScroll: true \}\)/)
})
