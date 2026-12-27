import { NextResponse } from "next/server"

export function GET() {
  return NextResponse.json({ ok: false, message: "使用 Windows 桌面版通过更新服务器检查发布信息。" }, { status: 410 })
}
