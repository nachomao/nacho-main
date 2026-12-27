"use strict"

const { CHANNELS, COMPONENTS, validateProfile } = require("./release-manifest.cjs")
const { KeyClaimError } = require("./tuf-client.cjs")

const DEVICE_DENIALS = new Set(["NO_DEVICE_IDENTITY", "DEVICE_UNAUTHORIZED", "CHANNEL_UNAUTHORIZED", "DEVICE_REVOKED"])
const parseDate = (value) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null

function publisherMatches(profile, root) {
  const { id, publicKey, sourceRepositories, repositories } = profile
  const saved = { id, publicKey, sourceRepositories, repositories }
  try {
    const { label: _label, ...authorized } = validateProfile(root.signed.publishers?.[id])
    if (JSON.stringify(saved) === JSON.stringify(authorized)) return
  } catch { /* 没有根授权，或根授权与本机配置不匹配。 */ }
  throw new Error("更新服务器未授权当前来源，或其发布者配置已变化")
}

function plainDetails(asset) {
  return { fileName: asset.fileName, sizeBytes: asset.sizeBytes, sha256: asset.sha256 }
}

function publicRelease(verified, target, profile) {
  const { manifest, digest, signerFingerprint, official } = verified
  return {
    target: { profileId: profile.id, channel: manifest.channel, component: manifest.component, version: manifest.version, digest },
    repository: manifest.release.repository, sourceRepository: manifest.source.repository,
    tag: manifest.release.tag, title: manifest.title, notes: manifest.notes,
    compatibility: manifest.compatibility, access: manifest.access, signerFingerprint,
    official, publishedAt: parseDate(target.publishedAt),
    sizeBytesByAsset: Object.fromEntries(Object.entries(manifest.assets).map(([key, asset]) => [key, asset.sizeBytes])),
    assets: Object.fromEntries(Object.entries(manifest.assets).map(([key, asset]) => [key, {
      ...plainDetails(asset),
      ...(asset.encrypted ? { encrypted: plainDetails(asset.encrypted) } : {}),
    }])),
  }
}

function createReleaseChecker({ tufClientFactory, getDeviceIdentity = () => null, getAppVersion = () => "0.0.0" } = {}) {
  let registering
  function clientFor(options) {
    if (!tufClientFactory) throw new Error("桌面运行时未配置更新服务器的 TUF 信任根")
    return tufClientFactory(options)
  }
  function begin(profile, channel) {
    profile = validateProfile(profile)
    if (!CHANNELS.includes(channel)) throw new Error("更新频道无效")
    return { profile, channel, client: clientFor({ profile, channel }), deviceClient: null }
  }
  function candidate(request, meta, component) {
    const { profile, channel, client } = request
    const result = client.selectRelease(meta, { profileId: profile.id, channel, component })
    if (result.status === "not-found") return null
    return { ...result.verified, signedTarget: result.release, proof: result.release.publisherProof,
      release: publicRelease(result.verified, result.release, profile) }
  }
  async function claim(request, result, meta) {
    if (result.manifest.access === "public") {
      if (Object.values(result.manifest.assets).some(asset => asset.encrypted)) throw new Error("此发布使用旧版加密制品，不支持自动安装")
      return null
    }
    if (result.manifest.schemaVersion !== 6) throw new Error("此受控制品不支持当前的 TUF 领钥协议")
    if (!request.deviceClient) {
      let identity
      try { identity = getDeviceIdentity() } catch { /* 安全存储不可用时，仅阻止受控安装。 */ }
      if (!identity) throw new KeyClaimError("本机设备身份不可用", "NO_DEVICE_IDENTITY", 401)
      request.deviceClient = clientFor({ profile: request.profile, channel: request.channel, deviceIdentity: identity })
    }
    const client = request.deviceClient
    const claimOnce = () => client.claimDek(result.signedTarget, meta)
    let grant
    try { grant = await claimOnce() } catch (error) {
      if (!(error instanceof KeyClaimError) || error.code !== "DEVICE_NOT_FOUND") throw error
      if (!registering) {
        registering = client.registerDevice({ channel: request.channel, appVersion: getAppVersion() })
          .finally(() => { registering = null })
      }
      await registering
      grant = await claimOnce()
    }
    if (!Buffer.isBuffer(grant?.dek) || grant.dek.length !== 32) {
      if (Buffer.isBuffer(grant?.dek)) grant.dek.fill(0)
      throw new Error("更新服务器没有返回有效的设备领钥回执")
    }
    return grant.dek
  }
  async function check(profile, channel) {
    const checkedNow = new Date().toISOString()
    function failure(error) {
      return { components: Object.fromEntries(COMPONENTS.map(component => [component, {
        status: "error", release: null, message: error.message || "更新服务器发布验证失败",
      }])), checkedAt: checkedNow }
    }
    let request, meta, stale = false
    try {
      request = begin(profile, channel)
      try { meta = await request.client.syncMetadata() } catch (error) {
        if (error.code !== "TUF_UNAVAILABLE") throw error
        meta = request.client.readCachedMetadata()
        if (!meta) throw error
        stale = true
      }
      publisherMatches(request.profile, meta.root)
    } catch (error) { return failure(error) }
    const results = await Promise.all(COMPONENTS.map(async (component) => {
      let result
      try {
        result = candidate(request, meta, component)
        if (stale) {
          // 离线未重新核实设备授权，不展示受控内容也不领钥。
          return [component, { status: "stale", release: result?.manifest.access === "public" ? result.release : null,
            message: "更新服务器暂不可达；缓存仅供查看" }]
        }
        if (!result) return [component, { status: "not-found", release: null }]
        const dek = await claim(request, result, meta)
        dek?.fill(0)
        return [component, { status: "available", release: result.release }]
      } catch (error) {
        if (result && error instanceof KeyClaimError && DEVICE_DENIALS.has(error.code)) {
          return [component, { status: "locked", release: result.release, message: error.message }]
        }
        return [component, { status: "error", release: null, message: error.message || "更新服务器发布验证失败" }]
      }
    }))
    const deadline = Math.min(...["root", "timestamp", "snapshot", "targets"].map(role => Date.parse(meta[role].signed.expires)))
    return { components: Object.fromEntries(results), checkedAt: meta.checkedAt || checkedNow,
      ...(Number.isFinite(deadline) ? { validUntil: new Date(deadline).toISOString() } : {}) }
  }
  async function confirm(profile, channel, component, target) {
    const request = begin(profile, channel)
    if (!COMPONENTS.includes(component) || target?.profileId !== request.profile.id || target?.channel !== channel ||
        target?.component !== component || typeof target?.version !== "string" || !/^[a-f0-9]{64}$/.test(target?.digest)) {
      throw new Error("更新选择已失效，请重新检查并确认")
    }
    const meta = await request.client.syncMetadata()
    publisherMatches(request.profile, meta.root)
    const result = candidate(request, meta, component)
    if (!result || result.release.target.version !== target.version || result.digest !== target.digest) {
      throw new Error("更新服务器的目标发布已变化，请重新检查并确认")
    }
    const dek = await claim(request, result, meta)
    const { manifest, digest, signerFingerprint, official, proof } = result
    return { manifest, digest, signerFingerprint, official, proof, dek }
  }
  return { check, confirm }
}

module.exports = { createReleaseChecker }
