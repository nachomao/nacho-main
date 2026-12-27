import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { alignRollingText, getRollingDirection, rollingSlots } from "../lib/number-animation"

test("数值增加向上滚动，减少向下滚动，相同值保持静止", () => {
  assert.equal(getRollingDirection(24, 31), "up")
  assert.equal(getRollingDirection(31, 24), "down")
  assert.equal(getRollingDirection(24, 24), "none")
})

test("位数变化时从右侧对齐，保证个位保持在同一列", () => {
  assert.deepEqual(alignRollingText("9", "10"), { previous: " 9", next: "10" })
  assert.deepEqual(alignRollingText("100", "99"), { previous: "100", next: " 99" })
  assert.deepEqual(alignRollingText("9.5", "10.2"), { previous: " 9.5", next: "10.2" })
})

test("数值容器继承父级行高，不产生 inline-block 基线留白", () => {
  const animatedNumberSource = readFileSync(new URL("../components/animated-number.tsx", import.meta.url), "utf8")
  const rollingNumberSource = readFileSync(new URL("../components/rolling-number.tsx", import.meta.url), "utf8")

  assert.match(animatedNumberSource, /display: "inline-flex", alignItems: "center", verticalAlign: "middle"/)
  assert.match(rollingNumberSource, /height: "1lh"/)
  assert.doesNotMatch(animatedNumberSource, /display: "inline-block", verticalAlign: "bottom"/)
})

test("24 到 27 只有个位滚动，重复值、符号和小数点保持静止", () => {
  const changes = (from: string, to: string) => rollingSlots(from, to).filter((slot) => slot.from !== slot.to)
  assert.deepEqual(changes("24", "27"), [{ from: "4", to: "7", place: 0, delay: 0 }])
  assert.deepEqual(changes("27", "27"), [])
  assert.deepEqual(changes("-4.2", "-4.3"), [{ from: "2", to: "3", place: 0, delay: 0 }])
  assert.equal(rollingSlots("99", "100").at(-1)?.place, 0)
  assert.equal(rollingSlots("100", "99")[0].to, " ")
  assert.ok(changes("0", "987654321").every(({ delay }) => delay <= 60))
})

test("数字槽位更新不带动卡片或未变位，图表关闭整条曲线的重绘动画", () => {
  const source = readFileSync(new URL("../components/rolling-number.tsx", import.meta.url), "utf8")
  assert.match(source, /from !== to && direction !== "none"/)
  assert.match(source, /key=\{place\}/)
  assert.match(source, /reduceMotion \? "none" : getRollingDirection/)
  assert.match(source, /window\.clearTimeout\(timer\)/)
  for (const file of ["balance-card", "revenue-card"]) {
    const chart = readFileSync(new URL("../components/" + file + ".tsx", import.meta.url), "utf8")
    assert.equal(chart.match(/<Area\b/g)?.length, chart.match(/isAnimationActive=\{false\}/g)?.length)
  }
})
