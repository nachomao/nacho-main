"use strict"

const { generateKeyPairSync, createHash, sign } = require("node:crypto")
const { canonicalJson } = require("../../src/envelope-crypto.cjs")

const defaultTime = Date.UTC(2030, 0, 1)
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex")
const bytes = (obj) => Buffer.from(JSON.stringify(obj, null, 2) + "\n")
const keyPair = (kind = "ed25519") => {
  const { publicKey, privateKey } = generateKeyPairSync(kind)
  return { publicKey: publicKey.export({ type: "spki", format: "pem" }), privateKey }
}
const envelope = (signed, keys) => ({ signed, signatures: keys.map(([keyid, key]) => ({
  keyid, sig: sign(null, canonicalJson(signed), key.privateKey).toString("base64"),
})) })

function createTufFixture() {
  const publisher = keyPair()
  const repo = "fixture/product"
  const repos = { panel: repo, server: repo }
  const profile = { id: "fixture", publicKey: publisher.publicKey, sourceRepositories: repos,
    repositories: { stable: repos, beta: repos, alpha: repos } }
  const roles = ["root", "timestamp", "snapshot", "targets"]
  const buildKeys = (suffix) => Object.fromEntries(roles.map((role) => [role, [`${role}-${suffix}`, keyPair()]]))
  const keys = buildKeys(1)
  const expiration = (now = defaultTime) => new Date(now + 3600_000).toISOString()
  function root(version = 1, current = keys, previous = current, expires = expiration()) {
    return envelope({ _type: "root", version, expires, revoked_keyids: [], publishers: { fixture: profile },
      keys: Object.fromEntries(Object.values(current).map(([id, key]) => [id,
        { keytype: "ed25519", keyval: { public: key.publicKey } }])),
      roles: Object.fromEntries(roles.map((role) => [role, { keyids: [current[role][0]], threshold: 1 }])),
    }, current === previous ? [current.root] : [previous.root, current.root])
  }

  function target({ version = "2.0.0", channel = "stable", component = "panel", access = "public", title = "Fixture release" } = {}) {
    const name = (name) => ({ fileName: name, sizeBytes: 3, sha256: "a".repeat(64) })
    const assets = component === "panel" ? { installer: name(`NachoPanel-Setup-${version}.exe`) } :
      { source: name(`nacho-server-source-${version}.tar.gz`), agent: name(`nacho-agent-${version}-win-x64.exe`) }
    if (access === "key") for (const asset of Object.values(assets)) {
      asset.encrypted = { ...name(`${asset.fileName}.nachoenc`), cipher: "nacho-aes-256-gcm-v1" }
    }
    const manifest = { schemaVersion: 6, channel, component, version, access, title, notes: "Fixture notes",
      source: { repository: repo, commit: "c".repeat(40) }, release: { repository: repo, tag: `${channel}-${component}-v${version}` },
      compatibility: { minPanelVersion: "0.0.0", minServerVersion: "0.0.0", minAgentVersion: "0.0.0" }, assets }
    const proof = bytes(manifest)
    const entry = structuredClone(manifest)
    for (const asset of Object.values(entry.assets)) {
      const url = `https://github.com/${repo}/releases/download/${manifest.release.tag}/${(asset.encrypted ?? asset).fileName}`
      asset.downloadUrl = url
      if (asset.encrypted) asset.encrypted.downloadUrl = url
    }
    return { ...entry, profileId: "fixture", releaseId: digest(proof), publishedAt: new Date(defaultTime).toISOString(),
      publisherProof: { manifest: proof.toString("base64"), signature: sign(null, proof, publisher.privateKey).toString("base64") },
      ...(access === "key" ? { keyGrantEndpoint: "/v1/keys/claim" } : {}) }
  }

  function publish({ version = 1, roleVersions = {}, targetMap = {}, rootChain = [], signer = keys, expires = expiration(),
    changes = {} } = {}) {
    const make = (role, fields) => bytes(envelope({ _type: role, version: roleVersions[role] ?? version, expires,
      ...fields, ...changes[role] }, [signer[role]]))
    const child = (role, payload) => ({ version: roleVersions[role] ?? version, length: payload.length, hashes: { sha256: digest(payload) } })
    const targets = make("targets", { targets: targetMap, revoked_devices: [] })
    const snapshot = make("snapshot", { meta: { "targets.json": child("targets", targets) } })
    const timestamp = make("timestamp", { meta: { "snapshot.json": child("snapshot", snapshot) } })
    return new Map([
      ...rootChain.map((item) => [`/v1/tuf/${item.signed.version}.root.json`, bytes(item)]),
      [`/v1/tuf/${roleVersions.targets ?? version}.targets.json`, targets],
      [`/v1/tuf/${roleVersions.snapshot ?? version}.snapshot.json`, snapshot],
      ["/v1/tuf/timestamp.json", timestamp],
    ])
  }

  function fetchFrom(getRoutes) {
    return async (url) => {
      const payload = getRoutes().get(new URL(url).pathname)
      return payload === undefined ? new Response(null, { status: 404 }) : new Response(payload)
    }
  }
  return { profile, keys, pinnedRoot: root(), root, buildKeys, expiration, target, publish, fetchFrom }
}

module.exports = { createTufFixture, defaultTime, keyPair }
