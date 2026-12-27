"use strict"

const fs = require("node:fs")
const path = require("node:path")
const { sha256 } = require("./release-manifest.cjs")
const { createTufClient, verifyRoleEnvelope } = require("./tuf-client.cjs")

const OFFICIAL_UPDATE_ORIGIN = "https://maojiu.cc"
const PINNED_ROOT_FILE = "trusted-tuf-root.json"

function loadPinnedRoot(file, expectedSha256) {
  if (!/^[a-f0-9]{64}$/i.test(expectedSha256 || "")) throw new Error("必须提供独立核对的 TUF 公有根文件 SHA-256")
  if (!file || !path.isAbsolute(file)) throw new Error("必须指定 TUF 公有根文件的绝对路径")
  const fd = fs.openSync(file, "r")
  let bytes
  try {
    const info = fs.fstatSync(fd)
    if (!info.isFile() || !info.size || info.size > 512 * 1024) throw new Error("TUF 公有根不是有效的元数据文件")
    bytes = Buffer.alloc(info.size)
    let offset = 0
    while (offset < bytes.length) {
      const read = fs.readSync(fd, bytes, offset, bytes.length - offset, offset)
      if (!read) throw new Error("读取时 TUF 公有根文件发生变化")
      offset += read
    }
    if (fs.fstatSync(fd).size !== bytes.length) throw new Error("读取时 TUF 公有根文件发生变化")
  } finally { fs.closeSync(fd) }
  const digest = sha256(bytes)
  if (digest !== expectedSha256.toLowerCase()) throw new Error("TUF 公有根文件 SHA-256 不匹配")
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(raw)) throw new Error("TUF 根只能包含公开元数据")
  const root = JSON.parse(raw)
  verifyRoleEnvelope(root, "root", root?.signed)
  return { root, bytes, digest }
}

function configuredRoot(env = process.env) {
  const { NACHO_TUF_ROOT_FILE: file, NACHO_TUF_ROOT_SHA256: digest } = env
  if (!file && !digest) return null
  return loadPinnedRoot(file, digest)
}

function assertStagedRoot(appDir, manifest = JSON.parse(fs.readFileSync(path.join(appDir, "package.json"), "utf8"))) {
  return loadPinnedRoot(path.join(appDir, PINNED_ROOT_FILE), manifest.tufRootSha256)
}

function createOfficialTufFactory({ appDir, cacheDir, openRoot = assertStagedRoot, fetcher, clock }) {
  let pinnedRoot, shared
  return ({ deviceIdentity } = {}) => {
    if (!pinnedRoot) {
      try { ({ root: pinnedRoot } = openRoot(appDir)) } catch {
        throw new Error("桌面运行时缺少有效的更新服务器 TUF 信任根")
      }
    }
    const options = { origin: OFFICIAL_UPDATE_ORIGIN, pinnedRoot, cacheDir, fetcher, clock }
    if (deviceIdentity) return createTufClient({ ...options, deviceIdentity })
    return shared ??= createTufClient(options)
  }
}

module.exports = { OFFICIAL_UPDATE_ORIGIN, PINNED_ROOT_FILE, loadPinnedRoot, configuredRoot, assertStagedRoot, createOfficialTufFactory }
