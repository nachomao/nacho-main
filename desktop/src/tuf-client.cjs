"use strict"

// 面板与自动化测试共用的 TUF 客户端验签 + 设备自动认证领钥 + 本地信封解密状态机。
// 遵循 TUF 1.0 角色分离验证链路：root（链式轮换跟随）→ timestamp → snapshot → targets → 发布者离线签名。
const { createPublicKey, randomBytes, randomUUID, verify } = require("node:crypto")
const fs = require("node:fs")
const fsp = require("node:fs/promises")
const path = require("node:path")
const { isDeepStrictEqual } = require("node:util")
const {
  canonicalJson, decryptFileEnvelope, sha256Hex, signHttpRequest, unwrapDekWithPrivateKey,
} = require("./envelope-crypto.cjs")
const { CHANNELS, COMPONENTS, assetUrl, compareVersions, decodeProof, verifyManifest } = require("./release-manifest.cjs")

const MAX_ROOT_HOPS = 64
const MAX_ROOT_CHAIN = 256
const MAX_META_BYTES = 512 * 1024
const MAX_BUNDLE_BYTES = 16 * 1024 * 1024
const MAX_DEVICE_BYTES = 32 * 1024
const MAX_TARGET_FLOORS = 4096
const META_CACHE_NAME = "tuf-verified-bundle.json"
const ROOT_CACHE_NAME = "tuf-verified-roots.json"
const REGISTER_PATH = "/v1/devices/register"
const GRANT_PATH = "/v1/keys/claim"
const HASH = /^[a-f0-9]{64}$/
const PROFILE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/
const TRANSIENT_CODES = new Set([
  "EAI_AGAIN", "ENOTFOUND", "ECONNREFUSED", "ECONNRESET", "ECONNABORTED", "EHOSTUNREACH", "ENETUNREACH", "EPIPE", "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET",
])
const DEVICE_ERRORS = new Set([
  "DEVICE_NOT_FOUND", "DEVICE_REVOKED", "DEVICE_UNAUTHORIZED", "DEVICE_NOT_AUTHORIZED", "DEVICE_AUTH_FAILED",
  "CHANNEL_UNAUTHORIZED", "DEVICE_ID_MISMATCH", "DEVICE_KEY_MISMATCH", "INVALID_DEVICE_PAYLOAD",
  "RELEASE_NOT_FOUND", "RELEASE_MISMATCH", "RELEASE_IS_PUBLIC",
])

class TufVerificationError extends Error {
  constructor(message, code = "TUF_VERIFICATION_FAILED") {
    super(message)
    this.name = "TufVerificationError"
    this.code = code
  }
}

class TufUnavailableError extends Error {
  constructor(message) {
    super(message)
    this.name = "TufUnavailableError"
    this.code = "TUF_UNAVAILABLE"
  }
}

class KeyClaimError extends Error {
  constructor(message, code = "KEY_CLAIM_DENIED", status = 403) {
    super(message)
    this.name = "KeyClaimError"
    this.code = code
    this.status = status
  }
}

function atomicWrite(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, content, { flag: "wx", mode: 0o600, flush: true })
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

function object(value) { return value !== null && typeof value === "object" && !Array.isArray(value) }
function own(object, key) { return object && Object.hasOwn(object, key) ? object[key] : undefined }
function positiveInteger(value) { return Number.isSafeInteger(value) && value >= 1 }
function freezeTree(value) {
  const todo = [value]
  while (todo.length) {
    const node = todo.pop()
    if (node && typeof node === "object" && !Object.isFrozen(node)) {
      Object.freeze(node)
      for (const child of Object.values(node)) if (child && typeof child === "object") todo.push(child)
    }
  }
  return value
}
function parseJson(bytes, role) {
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) } catch {
    throw new TufVerificationError(`TUF ${role} 数据格式无效`, "TUF_MALFORMED")
  }
}

function verifyRoleEnvelope(envelope, expectedType, rootSigned) {
  if (!object(envelope) || !object(envelope.signed) || !Array.isArray(envelope.signatures)) {
    throw new TufVerificationError(`TUF ${expectedType} 元数据格式无效`, "TUF_MALFORMED")
  }
  const { signed, signatures } = envelope
  if (signed._type !== expectedType || !positiveInteger(signed.version)) {
    throw new TufVerificationError(`TUF ${expectedType} 角色类型或版本无效`, "TUF_BAD_TYPE")
  }
  const roleDef = own(rootSigned?.roles, expectedType)
  if (!object(roleDef) || !Array.isArray(roleDef.keyids) || !positiveInteger(roleDef.threshold) ||
      roleDef.keyids.some((id) => typeof id !== "string") || !object(rootSigned.keys) ||
      (rootSigned.revoked_keyids !== undefined && (!Array.isArray(rootSigned.revoked_keyids) ||
        rootSigned.revoked_keyids.some((entry) => typeof entry?.keyid !== "string")))) {
    throw new TufVerificationError(`TUF root 缺少角色定义：${expectedType}`, "TUF_MISSING_ROLE")
  }
  const revoked = new Set((rootSigned.revoked_keyids || []).map((entry) => entry.keyid))
  const allowed = new Set(roleDef.keyids.filter((id) => !revoked.has(id)))
  const payload = canonicalJson(signed)
  const validSigners = new Set()
  for (const sigEntry of signatures) {
    if (!sigEntry || typeof sigEntry.keyid !== "string" || typeof sigEntry.sig !== "string") continue
    if (!allowed.has(sigEntry.keyid) || validSigners.has(sigEntry.keyid)) continue
    const keyMeta = own(rootSigned.keys, sigEntry.keyid)
    if (!keyMeta || keyMeta.keytype !== "ed25519" || typeof keyMeta.keyval?.public !== "string") continue
    try {
      const sigBytes = Buffer.from(sigEntry.sig, "base64")
      if (sigBytes.length !== 64) continue
      const key = createPublicKey(keyMeta.keyval.public)
      if (key.asymmetricKeyType === "ed25519" && verify(null, payload, key, sigBytes)) {
        validSigners.add(sigEntry.keyid)
      }
    } catch { /* 忽略格式错误签名，继续统计有效签名数 */ }
  }
  if (validSigners.size < roleDef.threshold) {
    throw new TufVerificationError(`TUF ${expectedType} 验签失败（有效签名不足）`, "TUF_BAD_SIGNATURE")
  }
  return envelope
}

function checkNotExpired(signed, role, now) {
  const expires = typeof signed.expires === "string" ? Date.parse(signed.expires) : NaN
  if (!Number.isFinite(expires) || !Number.isFinite(now)) {
    throw new TufVerificationError(`TUF ${role} 元数据过期时间无效`, "TUF_MALFORMED")
  }
  if (expires <= now) {
    throw new TufVerificationError(`TUF ${role} 元数据已过期`, "TUF_EXPIRED")
  }
}

function normalizeOrigin(origin, allowHttpLoopback) {
  try {
    if (typeof origin !== "string" || !/^https?:\/\/[^\s\\/?#@]+\/?$/i.test(origin)) throw new Error()
    const url = new URL(origin)
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    if (url.protocol === "https:" || (allowHttpLoopback && loopback && url.protocol === "http:")) return url.origin
  } catch { /* 地址没有通过规范化校验 */ }
  throw new TufVerificationError("更新服务器地址无效，必须使用 HTTPS", "TUF_INVALID_ORIGIN")
}

function readLocalBytes(file, maximum) {
  let fd
  try {
    fd = fs.openSync(file, "r")
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size < 1 || stat.size > maximum) throw new Error()
    const bytes = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset)
      if (n <= 0) throw new Error()
      offset += n
    }
    if (fs.readSync(fd, Buffer.alloc(1), 0, 1) !== 0) throw new Error()
    return bytes
  } catch (error) {
    if (error?.code === "ENOENT") return null
    throw new TufVerificationError("TUF 本地缓存不可读取", "TUF_CACHE_INVALID")
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

function signedDigest(envelope) { return sha256Hex(canonicalJson(envelope.signed)) }

function checkRoleFloor(next, previous, role) {
  if (!previous) return
  if (next.signed.version < previous.signed.version) throw new TufVerificationError(`检测到 TUF ${role} 版本回滚`, "TUF_ROLLBACK")
  if (next.signed.version === previous.signed.version && signedDigest(next) !== signedDigest(previous)) {
    throw new TufVerificationError(`TUF ${role} 同版本内容不一致`, "TUF_EQUIVOCATION")
  }
}

function verifyNextRoot(next, current) {
  if (next?.signed?.version !== current.signed.version + 1) {
    throw new TufVerificationError("TUF 根版本不连续", "TUF_ROOT_CHAIN_BROKEN")
  }
  verifyRoleEnvelope(next, "root", current.signed)
  verifyRoleEnvelope(next, "root", next.signed)
}

function newerRootChain(a, b) {
  if (!a) return b
  if (!b) return a
  const tip = (chain) => chain.at(-1).signed.version
  const [higher, lower] = tip(a) >= tip(b) ? [a, b] : [b, a]
  const overlap = higher.find((entry) => entry.signed.version === tip(lower))
  if (!overlap || signedDigest(overlap) !== signedDigest(lower.at(-1))) {
    throw new TufVerificationError("TUF 根轮换链与最新信任状态不一致", "TUF_ROOT_CHAIN_BROKEN")
  }
  return higher
}

function expectedChild(parent, role) {
  const entry = own(parent.signed.meta, `${role}.json`)
  if (!object(entry) || !positiveInteger(entry.version) || !positiveInteger(entry.length) || entry.length > MAX_META_BYTES ||
      typeof entry.hashes?.sha256 !== "string" || !HASH.test(entry.hashes.sha256)) {
    throw new TufVerificationError(`TUF 元数据缺少有效的 ${role} 摘要`, "TUF_MALFORMED")
  }
  return entry
}

function verifyMetadataRole(bytes, role, root, expected) {
  if (expected && (bytes.length !== expected.length || sha256Hex(bytes) !== expected.hashes.sha256)) {
    throw new TufVerificationError(`TUF ${role} 与上级元数据的哈希或长度不符`, "TUF_HASH_MISMATCH")
  }
  const envelope = verifyRoleEnvelope(parseJson(bytes, role), role, root.signed)
  if (expected && envelope.signed.version !== expected.version) {
    throw new TufVerificationError(`TUF ${role} 与上级元数据的版本不符`, "TUF_VERSION_MISMATCH")
  }
  return envelope
}

function coordinatesValid(profileId, channel, component) {
  return typeof profileId === "string" && PROFILE_ID.test(profileId) && CHANNELS.includes(channel) && COMPONENTS.includes(component)
}

function projectAsset(manifest, asset) {
  const downloadUrl = assetUrl(manifest, asset)
  return { ...asset, downloadUrl, ...(asset.encrypted ? { encrypted: { ...asset.encrypted, downloadUrl } } : {}) }
}

function verifyTarget(meta, profileId, channel, component) {
  if (!coordinatesValid(profileId, channel, component)) {
    throw new TufVerificationError("TUF 发布目标坐标无效", "TUF_TARGET_INVALID")
  }
  const target = own(meta.targets.signed.targets, `${profileId}/${channel}/${component}`)
  if (target === undefined) return null
  if (!object(target) || target.profileId !== profileId || target.channel !== channel || target.component !== component ||
      typeof target.version !== "string" || typeof target.releaseId !== "string" || !HASH.test(target.releaseId)) {
    throw new TufVerificationError("TUF 发布目标与坐标不匹配", "TUF_TARGET_INVALID")
  }
  const publisher = own(meta.root.signed.publishers, profileId)
  if (publisher?.id !== profileId) throw new TufVerificationError("TUF 根元数据未信任该发布来源", "PUBLISHER_UNTRUSTED")
  let verified
  try {
    const proof = decodeProof(target.publisherProof)
    verified = verifyManifest(proof.bytes, proof.signature, publisher, { channel, component, version: target.version })
  } catch {
    throw new TufVerificationError("TUF 发布目标的离线清单或签名无效", "TUF_TARGET_PROOF_INVALID")
  }
  if (verified.digest !== target.releaseId) {
    throw new TufVerificationError("TUF 发布摘要与离线签名清单不符", "MANIFEST_DIGEST_MISMATCH")
  }
  const { manifest } = verified
  const { assets, ...fields } = manifest
  const expectedAssets = Object.fromEntries(Object.entries(assets).map(([key, asset]) => [key, projectAsset(manifest, asset)]))
  const expectedGrantPath = manifest.access === "key" ? GRANT_PATH : undefined
  if (Object.keys(fields).some((key) => !isDeepStrictEqual(target[key], fields[key])) ||
      target.authenticodeThumbprint !== manifest.authenticodeThumbprint ||
      !isDeepStrictEqual(target.assets, expectedAssets) || target.keyGrantEndpoint !== expectedGrantPath) {
    throw new TufVerificationError("TUF 发布目标字段、制品或领钥路径与已签名清单不符", "TUF_TARGET_MISMATCH")
  }
  return { target, verified }
}

function applyTargetFloors(meta, previous) {
  const targetMap = meta.targets.signed.targets
  const revoked = meta.targets.signed.revoked_devices
  if (!object(targetMap) || (revoked !== undefined && (!Array.isArray(revoked) ||
      revoked.some((entry) => typeof entry?.deviceId !== "string")))) {
    throw new TufVerificationError("TUF 发布目标或吊销名单格式无效", "TUF_MALFORMED")
  }
  const floors = { ...previous }
  for (const key of Object.keys(targetMap)) {
    const parts = key.split("/")
    if (parts.length !== 3) throw new TufVerificationError("TUF 发布目标坐标无效", "TUF_TARGET_INVALID")
    const { target, verified } = verifyTarget(meta, ...parts)
    const floor = own(floors, key)
    if (floor) {
      const order = compareVersions(verified.manifest.version, floor.version)
      if (order < 0) throw new TufVerificationError(`TUF 发布目标 ${key} 版本回滚`, "TUF_TARGET_ROLLBACK")
      if (order === 0 && floor.digest !== verified.digest) {
        throw new TufVerificationError(`TUF 发布目标 ${key} 同版本清单发生变化`, "TUF_TARGET_EQUIVOCATION")
      }
    }
    floors[key] = { version: target.version, digest: verified.digest }
  }
  if (Object.keys(floors).length > MAX_TARGET_FLOORS) throw new TufVerificationError("TUF 发布目标数量超限", "TUF_SIZE_LIMIT")
  return floors
}

/** 创建绑定到 HTTPS 源及内置根的 TUF 客户端。HTTP 只能为本机测试显式打开。 */
function createTufClient({
  origin, pinnedRoot, cacheDir, deviceIdentity = null, fetcher = (...args) => fetch(...args), clock = Date.now,
  allowHttpLoopback = false, requestTimeoutMs = 12_000,
}) {
  const baseOrigin = normalizeOrigin(origin, allowHttpLoopback)
  const bundleFile = path.join(cacheDir, META_CACHE_NAME)
  const rootsFile = path.join(cacheDir, ROOT_CACHE_NAME)
  const anchor = freezeTree(structuredClone(pinnedRoot))
  const requestTimeout = positiveInteger(requestTimeoutMs) ? Math.min(requestTimeoutMs, 30_000) : 12_000
  let syncing = null

  function trustAnchor() {
    if (anchor?.signed?._type !== "root") {
      throw new TufVerificationError("缺少内置初始 TUF 根元数据", "TUF_NO_PINNED_ROOT")
    }
    return verifyRoleEnvelope(anchor, "root", anchor.signed)
  }

  function reverifyRootChain(roots) {
    const pin = trustAnchor()
    if (!Array.isArray(roots) || roots.length < 1 || roots.length > MAX_ROOT_CHAIN) {
      throw new TufVerificationError("TUF 本地根轮换链无效", "TUF_ROOT_CHAIN_BROKEN")
    }
    const anchorIndex = roots.findIndex((candidate) => candidate?.signed?.version === pin.signed.version)
    if (anchorIndex < 0 || signedDigest(roots[anchorIndex]) !== signedDigest(pin)) {
      throw new TufVerificationError("TUF 本地根轮换链不匹配内置根", "TUF_ROOT_CHAIN_BROKEN")
    }
    const chain = [pin]
    for (const next of roots.slice(anchorIndex + 1)) {
      verifyNextRoot(next, chain.at(-1))
      chain.push(next)
    }
    return chain
  }

  function verifyBundle(root, raw, checkedAt) {
    const timestamp = verifyMetadataRole(raw.timestamp, "timestamp", root)
    const snapshot = verifyMetadataRole(raw.snapshot, "snapshot", root, expectedChild(timestamp, "snapshot"))
    const targets = verifyMetadataRole(raw.targets, "targets", root, expectedChild(snapshot, "targets"))
    return { root, timestamp, snapshot, targets, checkedAt }
  }

  function readTrustedRootChain(bundleChain) {
    const bytes = readLocalBytes(rootsFile, MAX_BUNDLE_BYTES)
    const known = bytes ? reverifyRootChain(parseJson(bytes, "本地根轮换链")) : null
    return newerRootChain(known, bundleChain) ?? [trustAnchor()]
  }

  function persistRootChain(chain) {
    const previous = readTrustedRootChain()
    const newest = newerRootChain(previous, chain)
    if (newest === previous) return newest
    const encoded = JSON.stringify(newest)
    if (Buffer.byteLength(encoded, "utf8") > MAX_BUNDLE_BYTES) {
      throw new TufVerificationError("TUF 本地根轮换链超限", "TUF_SIZE_LIMIT")
    }
    // 双门限根轮换独立生效，后续角色失败也不能恢复被轮换的密钥。
    atomicWrite(rootsFile, encoded)
    return newest
  }

  function rawFromCache(values) {
    if (!object(values)) throw new TufVerificationError("TUF 本地元数据格式无效", "TUF_CACHE_INVALID")
    return Object.fromEntries(["timestamp", "snapshot", "targets"].map((role) => {
      const value = own(values, role)
      const size = typeof value === "string" ? Buffer.byteLength(value, "utf8") : 0
      if (size === 0 || size > MAX_META_BYTES) throw new TufVerificationError("TUF 本地元数据大小无效", "TUF_CACHE_INVALID")
      return [role, Buffer.from(value, "utf8")]
    }))
  }

  function readState() {
    const bytes = readLocalBytes(bundleFile, MAX_BUNDLE_BYTES)
    if (!bytes) return null
    const cache = parseJson(bytes, "本地缓存")
    if (cache?.schemaVersion !== 1 || typeof cache.checkedAt !== "string" || !Number.isFinite(Date.parse(cache.checkedAt)) ||
        !object(cache.targetFloors) || Object.keys(cache.targetFloors).length > MAX_TARGET_FLOORS) {
      throw new TufVerificationError("TUF 本地缓存格式无效", "TUF_CACHE_INVALID")
    }
    const chain = reverifyRootChain(cache.roots)
    const floors = cache.targetFloors
    for (const [key, floor] of Object.entries(floors)) {
      const parts = key.split("/")
      if (parts.length !== 3 || !coordinatesValid(...parts) || !object(floor) || !HASH.test(floor.digest ?? "")) {
        throw new TufVerificationError("TUF 本地发布版本下限格式无效", "TUF_CACHE_INVALID")
      }
      try { compareVersions(floor.version, floor.version) } catch {
        throw new TufVerificationError("TUF 本地发布版本下限格式无效", "TUF_CACHE_INVALID")
      }
    }
    const meta = verifyBundle(chain.at(-1), rawFromCache(cache.raw), cache.checkedAt)
    if (!isDeepStrictEqual(floors, applyTargetFloors(meta, floors))) {
      throw new TufVerificationError("TUF 本地缓存缺少已接受的发布版本下限", "TUF_CACHE_INVALID")
    }
    return { chain, meta, floors }
  }

  function readLegacyFloors(chain) {
    // 旧版分离缓存只用于迁移版本下限：必须由现在已重建的根链验证，永不用于离线展示。
    try {
      const legacyRootBytes = readLocalBytes(path.join(cacheDir, "tuf-root.json"), MAX_META_BYTES)
      const legacyRoot = legacyRootBytes ? parseJson(legacyRootBytes, "旧根") : trustAnchor()
      const root = chain.find((item) => item.signed.version === legacyRoot.signed.version && signedDigest(item) === signedDigest(legacyRoot))
      if (!root) return null
      const raw = Object.fromEntries(["timestamp", "snapshot", "targets"].map((role) =>
        [role, readLocalBytes(path.join(cacheDir, `tuf-${role}.json`), MAX_META_BYTES)]))
      if (Object.values(raw).some((value) => !value)) return null
      const meta = verifyBundle(root, raw, null)
      return { meta, floors: applyTargetFloors(meta, {}) }
    } catch { return null }
  }

  function assertCurrent(meta, now) {
    for (const role of ["root", "timestamp", "snapshot", "targets"]) checkNotExpired(meta[role].signed, role, now)
  }

  function readCachedMetadata() {
    const state = readState()
    if (!state) return null
    const trustedRoot = readTrustedRootChain(state.chain).at(-1)
    if (trustedRoot.signed.version !== state.meta.root.signed.version) return null
    try { assertCurrent(state.meta, clock()) } catch (error) {
      if (error?.code === "TUF_EXPIRED") return null
      throw error
    }
    return freezeTree(state.meta)
  }

  function transportError(error, signal) {
    const detail = error?.cause ?? error
    const details = Array.isArray(detail?.errors) ? detail.errors : [detail]
    if (signal.aborted || (details.length && details.every((item) => TRANSIENT_CODES.has(item?.code)))) {
      return new TufUnavailableError("更新服务器连接暂时不可用")
    }
    return new TufVerificationError("更新服务器请求失败", "TUF_FETCH_FAILED")
  }

  function withDeadline(signal, operation) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) { reject(signal.reason); return }
      const onAbort = () => reject(signal.reason)
      signal.addEventListener("abort", onAbort, { once: true })
      Promise.resolve().then(operation).then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort))
    })
  }

  function discardBody(response) {
    void response?.body?.cancel?.().catch(() => {})
  }

  async function request(requestPath, options = {}, parentSignal) {
    const timeout = AbortSignal.timeout(requestTimeout)
    const signal = parentSignal ? AbortSignal.any([timeout, parentSignal]) : timeout
    let response
    try {
      response = await withDeadline(signal, () => fetcher(`${baseOrigin}${requestPath}`, {
        method: "GET", redirect: "manual", cache: "no-store", ...options,
        headers: { "User-Agent": "Nacho-TUF-Client", ...options.headers }, signal,
      }))
    } catch (error) { throw transportError(error, signal) }
    if (response.redirected || (response.status >= 300 && response.status < 400) || response.type === "opaqueredirect") {
      discardBody(response)
      throw new TufVerificationError("更新服务器不允许重定向", "TUF_FETCH_FAILED")
    }
    if (response.status === 429 || (response.status >= 500 && response.status <= 599)) {
      discardBody(response)
      throw new TufUnavailableError(`更新服务器暂时不可用（HTTP ${response.status}）`)
    }
    return { response, signal }
  }

  async function readResponse({ response, signal }, limit, { allowEmpty = false } = {}) {
    const size = response.headers.get("content-length")
    if (size !== null && (!/^\d+$/.test(size) || Number(size) > limit)) {
      discardBody(response)
      throw new TufVerificationError("更新服务器响应大小超限", "TUF_SIZE_LIMIT")
    }
    const reader = response.body?.getReader()
    if (reader) {
      const buffer = Buffer.alloc(limit)
      let length = 0
      let completed = false
      try {
        for (;;) {
          let chunk
          try { chunk = await withDeadline(signal, () => reader.read()) } catch (error) { throw transportError(error, signal) }
          if (chunk.done) { completed = true; break }
          if (chunk.value.byteLength > limit - length) {
            throw new TufVerificationError("更新服务器响应大小超限", "TUF_SIZE_LIMIT")
          }
          buffer.set(chunk.value, length)
          length += chunk.value.byteLength
        }
        if (length || allowEmpty) return buffer.subarray(0, length)
      } finally {
        if (!completed) void reader.cancel().catch(() => {})
        reader.releaseLock()
      }
    } else if (allowEmpty) return Buffer.alloc(0)
    throw new TufVerificationError("更新服务器响应为空", "TUF_MALFORMED")
  }

  async function fetchRaw(requestPath, signal, { allowMissing = false } = {}) {
    const fetched = await request(requestPath, {}, signal)
    const { response } = fetched
    if (!response.ok) {
      discardBody(response)
      if (allowMissing && response.status === 404) return null
      throw new TufVerificationError(`TUF 元数据请求失败（HTTP ${response.status}）`, "TUF_FETCH_FAILED")
    }
    return readResponse(fetched, MAX_META_BYTES)
  }

  async function rotateRoot(roots, signal) {
    let chain = roots
    for (let hops = 0; hops <= MAX_ROOT_HOPS; hops++) {
      const current = chain.at(-1)
      const nextVersion = current.signed.version + 1
      if (!positiveInteger(nextVersion)) throw new TufVerificationError("TUF 根版本超限", "TUF_ROOT_CHAIN_BROKEN")
      const bytes = await fetchRaw(`/v1/tuf/${nextVersion}.root.json`, signal, { allowMissing: true })
      if (!bytes) {
        const latest = newerRootChain(readTrustedRootChain(), chain)
        if (latest.at(-1).signed.version > current.signed.version) { chain = latest; continue }
        checkNotExpired(current.signed, "root", clock())
        return chain
      }
      if (hops === MAX_ROOT_HOPS || chain.length >= MAX_ROOT_CHAIN) {
        throw new TufVerificationError("TUF 根轮换链超限", "TUF_ROOT_CHAIN_BROKEN")
      }
      const root = parseJson(bytes, "root")
      verifyNextRoot(root, current)
      chain = persistRootChain([...chain, root])
    }
    throw new TufVerificationError("TUF 根轮换链超限", "TUF_ROOT_CHAIN_BROKEN")
  }

  async function updateRoot() {
    const chain = await rotateRoot(readTrustedRootChain(readState()?.chain), AbortSignal.timeout(60_000))
    return freezeTree(chain.at(-1))
  }

  function enforceFloors(next, previous) {
    for (const role of ["root", "timestamp", "snapshot", "targets"]) checkRoleFloor(next[role], previous?.meta[role], role)
    return applyTargetFloors(next, previous?.floors ?? {})
  }

  async function synchronize() {
    const signal = AbortSignal.timeout(60_000)
    const old = readState()
    const chain = await rotateRoot(readTrustedRootChain(old?.chain), signal)
    const root = chain.at(-1)
    const previous = old ?? readLegacyFloors(chain)
    const raw = { timestamp: await fetchRaw("/v1/tuf/timestamp.json", signal) }
    const timestamp = verifyMetadataRole(raw.timestamp, "timestamp", root)
    checkRoleFloor(timestamp, previous?.meta.timestamp, "timestamp")
    checkNotExpired(timestamp.signed, "timestamp", clock())

    const snapshotExpected = expectedChild(timestamp, "snapshot")
    raw.snapshot = await fetchRaw(`/v1/tuf/${snapshotExpected.version}.snapshot.json`, signal)
    const snapshot = verifyMetadataRole(raw.snapshot, "snapshot", root, snapshotExpected)
    checkRoleFloor(snapshot, previous?.meta.snapshot, "snapshot")
    checkNotExpired(snapshot.signed, "snapshot", clock())

    const targetsExpected = expectedChild(snapshot, "targets")
    raw.targets = await fetchRaw(`/v1/tuf/${targetsExpected.version}.targets.json`, signal)
    const targets = verifyMetadataRole(raw.targets, "targets", root, targetsExpected)
    const now = clock()
    const meta = { root, timestamp, snapshot, targets, checkedAt: new Date(now).toISOString() }
    assertCurrent(meta, now)

    let targetFloors = enforceFloors(meta, previous)
    // 不同客户端实例可能在网络等待期间完成刷新；写入前重新比较同一个原子缓存。
    const latest = readState()
    const newest = newerRootChain(readTrustedRootChain(latest?.chain), chain).at(-1)
    if (newest.signed.version > root.signed.version) {
      throw new TufVerificationError("TUF 根已轮换，请重新检查", "TUF_ROOT_CHAIN_BROKEN")
    }
    if (latest) targetFloors = enforceFloors(meta, latest)
    const persisted = JSON.stringify({ schemaVersion: 1, checkedAt: meta.checkedAt, roots: chain,
      raw: Object.fromEntries(Object.entries(raw).map(([role, data]) => [role, data.toString("utf8")])), targetFloors })
    if (Buffer.byteLength(persisted, "utf8") > MAX_BUNDLE_BYTES) {
      throw new TufVerificationError("TUF 本地元数据总大小超限", "TUF_SIZE_LIMIT")
    }
    atomicWrite(bundleFile, persisted)
    return freezeTree(meta)
  }

  function syncMetadata() {
    if (!syncing) syncing = synchronize().finally(() => { syncing = null })
    return syncing
  }
  async function signedDevicePost(requestPath, payload) {
    if (!deviceIdentity?.deviceId || !deviceIdentity?.auth?.privateKey) {
      throw new KeyClaimError("设备身份未初始化", "NO_DEVICE_IDENTITY", 401)
    }
    const bodyBytes = Buffer.from(JSON.stringify(payload), "utf8")
    if (bodyBytes.length > MAX_DEVICE_BYTES) throw new TufVerificationError("设备请求大小超限", "TUF_SIZE_LIMIT")
    const timestamp = String(clock())
    const nonce = randomBytes(16).toString("hex")
    const signature = signHttpRequest({
      method: "POST",
      path: requestPath,
      timestamp,
      nonce,
      bodyBytes,
      privateKey: deviceIdentity.auth.privateKey,
    })
    const fetched = await request(requestPath, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Nacho-Device-Id": deviceIdentity.deviceId,
        "X-Nacho-Timestamp": timestamp,
        "X-Nacho-Nonce": nonce,
        "X-Nacho-Signature": signature,
      },
      body: bodyBytes,
    })
    const { response } = fetched
    const raw = await readResponse(fetched, MAX_DEVICE_BYTES, { allowEmpty: !response.ok })
    let parsed = null
    if (raw.length) {
      try { parsed = parseJson(raw, "设备响应") } catch (error) { if (response.ok) throw error }
    }
    if (!response.ok) {
      throw new KeyClaimError(
        `设备请求未获授权（HTTP ${response.status}）`,
        DEVICE_ERRORS.has(parsed?.code) ? parsed.code : (response.status === 401 ? "DEVICE_AUTH_FAILED" : "KEY_CLAIM_DENIED"),
        response.status,
      )
    }
    if (parsed?.ok !== true || !object(parsed.data)) throw new TufVerificationError("设备响应格式无效", "TUF_MALFORMED")
    return parsed.data
  }

  async function registerDevice({ channel = "stable", platform = process.platform, appVersion = "0.0.0", label = "" } = {}) {
    if (!deviceIdentity?.deviceId || !deviceIdentity?.auth?.publicKey || !deviceIdentity?.encryption?.publicKey) {
      throw new KeyClaimError("设备身份未初始化", "NO_DEVICE_IDENTITY", 401)
    }
    return signedDevicePost(REGISTER_PATH, {
      deviceId: deviceIdentity.deviceId,
      authPublicKey: deviceIdentity.auth.publicKey,
      encPublicKey: deviceIdentity.encryption.publicKey,
      channel,
      platform,
      appVersion,
      ...(label ? { label } : {}),
    })
  }

  function verifyGrantSignature(grantResponse, rootSigned, expectedReleaseId) {
    const { grant, signature } = grantResponse || {}
    if (!object(grant) || !object(signature) || typeof signature.keyid !== "string" || typeof signature.sig !== "string") {
      throw new TufVerificationError("密钥授权回执缺少有效签名", "GRANT_SIGNATURE_MISSING")
    }
    const roleDef = rootSigned.roles?.targets
    const revoked = new Set((rootSigned.revoked_keyids || []).map((entry) => entry.keyid))
    if (!roleDef?.keyids?.includes(signature.keyid) || revoked.has(signature.keyid)) {
      throw new TufVerificationError("密钥授权回执签名密钥不受信任或已吊销", "GRANT_KEY_UNTRUSTED")
    }
    const keyMeta = own(rootSigned.keys, signature.keyid)
    if (keyMeta?.keytype !== "ed25519" || !keyMeta?.keyval?.public) {
      throw new TufVerificationError("找不到授权回执签名公钥", "GRANT_KEY_MISSING")
    }
    let ok = false
    try {
      const key = createPublicKey(keyMeta.keyval.public)
      const bytes = Buffer.from(signature.sig, "base64")
      ok = key.asymmetricKeyType === "ed25519" && bytes.length === 64 && verify(null, canonicalJson(grant), key, bytes)
    } catch { /* 对服务端返回的内部签名错误使用本地消息 */ }
    if (!ok) throw new TufVerificationError("密钥授权回执签名校验失败", "GRANT_BAD_SIGNATURE")
    if (grant.schemaVersion !== 6 || grant.deviceId !== deviceIdentity.deviceId ||
        grant.releaseId !== expectedReleaseId || grant.manifestSha256 !== expectedReleaseId ||
        !positiveInteger(grant.grantVersion)) {
      throw new TufVerificationError("密钥授权回执与设备或版本不匹配", "GRANT_BINDING_MISMATCH")
    }
    const expiresAt = typeof grant.expiresAt === "string" ? Date.parse(grant.expiresAt) : NaN
    if (!Number.isFinite(expiresAt) || expiresAt <= clock()) {
      throw new TufVerificationError("密钥授权回执已过期", "GRANT_EXPIRED")
    }
    return grant
  }

  function currentGrantMeta(targetEntry) {
    // 领钥前后重新比对最新接受的信任状态；并发更新撤回或吊销时，旧检查不得继续使用。
    const current = readCachedMetadata()
    const selected = current && verifyTarget(current, targetEntry.profileId, targetEntry.channel, targetEntry.component)
    if (!selected || selected.target.access !== "key" || selected.target.releaseId !== targetEntry.releaseId ||
        selected.target.version !== targetEntry.version) {
      throw new TufVerificationError("受控发布已变化或不再可用，请重新检查", "TUF_TARGET_INVALID")
    }
    const revokedDevices = current.targets.signed.revoked_devices || []
    if (revokedDevices.some((entry) => entry.deviceId === deviceIdentity.deviceId)) {
      throw new KeyClaimError("该设备已被吊销，停止分发密钥并拒绝更新", "DEVICE_REVOKED", 403)
    }
    return current
  }

  async function claimDek(targetEntry, syncedMeta) {
    if (!targetEntry || targetEntry.keyGrantEndpoint !== GRANT_PATH ||
        !coordinatesValid(targetEntry.profileId, targetEntry.channel, targetEntry.component)) {
      throw new TufVerificationError("受控发布领钥路径或坐标无效", "TUF_TARGET_INVALID")
    }
    if (!deviceIdentity?.deviceId || !deviceIdentity?.encryption?.privateKey) {
      throw new KeyClaimError("设备身份未初始化", "NO_DEVICE_IDENTITY", 401)
    }
    if (!syncedMeta) throw new TufVerificationError("受控发布未同步，请重新检查", "TUF_TARGET_INVALID")
    assertCurrent(syncedMeta, clock())
    currentGrantMeta(targetEntry)
    const grantResponse = await signedDevicePost(GRANT_PATH, {
      releaseId: targetEntry.releaseId,
      channel: targetEntry.channel,
      component: targetEntry.component,
      version: targetEntry.version,
    })
    const grant = verifyGrantSignature(grantResponse, currentGrantMeta(targetEntry).root.signed, targetEntry.releaseId)
    const expectedAad = {
      releaseId: grant.releaseId,
      manifestSha256: grant.manifestSha256,
      deviceId: deviceIdentity.deviceId,
      grantVersion: grant.grantVersion,
    }
    let dek
    try { dek = unwrapDekWithPrivateKey(grant.wrappedDek, deviceIdentity.encryption.privateKey, expectedAad) } catch {
      throw new TufVerificationError("受控发布的内容密钥解包失败", "GRANT_UNWRAP_FAILED")
    }
    return { dek, grant }
  }

  function selectRelease(meta, { profileId = "official", channel = "stable", component = "panel" } = {}) {
    const selected = verifyTarget(meta, profileId, channel, component)
    if (!selected) return { status: "not-found", release: null, meta }
    return { status: "available", release: selected.target, verified: selected.verified, meta }
  }

  async function checkRelease(options) {
    return selectRelease(await syncMetadata(), options)
  }

  async function downloadAndVerifyUpdate({
    profileId = "official", channel = "stable", component = "panel", assetKey, outputPath, downloadAsset,
  }) {
    const checked = await checkRelease({ profileId, channel, component })
    if (checked.status !== "available" || !checked.release) {
      throw new TufVerificationError("当前频道暂无可用版本", "NO_RELEASE")
    }
    const { release, verified, meta } = checked
    const plainAsset = verified.manifest.assets[assetKey]
    if (!plainAsset) throw new TufVerificationError(`发布清单缺少制品：${assetKey}`, "MISSING_ASSET")
    const targetAsset = release.assets[assetKey]
    const url = targetAsset?.encrypted?.downloadUrl || targetAsset?.downloadUrl

    if (release.access === "public") {
      await downloadAsset(url, outputPath, plainAsset)
      const actual = await fsp.readFile(outputPath)
      if (actual.length !== plainAsset.sizeBytes || sha256Hex(actual) !== plainAsset.sha256) {
        await fsp.rm(outputPath, { force: true })
        throw new TufVerificationError("公开制品大小或 SHA-256 校验失败", "ASSET_HASH_MISMATCH")
      }
      return { release, verified, access: "public", outputPath }
    }

    // 受控版本：设备认证领钥 → 下载密文并验哈希 → 本地解包解密 → 核对明文哈希 → 清零 DEK。
    const { dek, grant } = await claimDek(release, meta)
    const cipherPath = `${outputPath}.${randomUUID()}.nachoenc`
    try {
      await downloadAsset(url, cipherPath, plainAsset.encrypted)
      const cipherStat = await fsp.stat(cipherPath)
      const cipherDigest = sha256Hex(await fsp.readFile(cipherPath))
      if (cipherStat.size !== plainAsset.encrypted.sizeBytes || cipherDigest !== plainAsset.encrypted.sha256) {
        throw new TufVerificationError("受控密文包大小或 SHA-256 校验失败", "CIPHER_HASH_MISMATCH")
      }
      const context = `${release.channel}:${release.component}:${release.version}:${plainAsset.fileName}`
      await decryptFileEnvelope(cipherPath, outputPath, dek, context, plainAsset)
      return { release, verified, access: "key", grantVersion: grant.grantVersion, outputPath }
    } finally {
      dek.fill(0)
      await fsp.rm(cipherPath, { force: true }).catch(() => {})
    }
  }

  return {
    updateRoot,
    syncMetadata,
    readCachedMetadata,
    selectRelease,
    registerDevice,
    claimDek,
    checkRelease,
    downloadAndVerifyUpdate,
  }
}

module.exports = {
  TufVerificationError,
  TufUnavailableError,
  KeyClaimError,
  verifyRoleEnvelope,
  createTufClient,
}
