"use strict"
const assert = require("node:assert/strict")
const test = require("node:test")
const { generateKeyPairSync } = require("node:crypto")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { createReleaseChecker } = require("../src/release-discovery.cjs")
const { KeyClaimError } = require("../src/tuf-client.cjs")
const { createOfficialTufFactory } = require("../src/tuf-trust.cjs")
const { createTufFixture, defaultTime } = require("./fixtures/tuf.cjs")

const { publicKey } = generateKeyPairSync("ed25519")
const repo = { panel: "fixture/panel", server: "fixture/server" }
const profile = { id: "fixture", publicKey: publicKey.export({ type: "spki", format: "pem" }),
  sourceRepositories: repo, repositories: { stable: repo, beta: repo, alpha: repo } }
const checkTime = "2026-11-29T04:00:00.000Z"

function fixture() {
  const events = []
  const latest = { root: { signed: { publishers: { fixture: profile }, expires: "2030-01-01" } },
    targets: { signed: { expires: "2030-01-01" } }, snapshot: { signed: { expires: "2030-01-01" } },
    timestamp: { signed: { expires: "2030-01-01" } }, checkedAt: checkTime }
  const products = new Map()
  let failure, registered = false, approved = false, currentCache = latest
  function product(channel, component, version, access = "public", digest = version === "1.2.3" ? "a" : "b") {
    const asset = (fileName, n) => ({ fileName, sha256: "c".repeat(64), sizeBytes: n,
      ...(access === "key" ? { encrypted: { fileName: fileName + ".nachoenc", sha256: "d".repeat(64), sizeBytes: n + 20 } } : {}) })
    const manifest = { schemaVersion: 6, channel, component, access, version, source: { repository: repo[component] },
      release: { repository: repo[component], tag: channel + "-" + component + "-v" + version },
      title: version + " test title", notes: "release notes", compatibility: { minPanelVersion: "0.0.0" },
      assets: component === "panel" ? { installer: asset("panel.exe", 31) } :
        { source: asset("source.tar.gz", 42), agent: asset("agent.exe", 53) } }
    const proof = { manifest: "original-raw-manifest", signature: "original-raw-signature" }
    products.set(channel + "/" + component, { status: "available",
      release: { publisherProof: proof, publishedAt: checkTime },
      verified: { manifest, digest: digest.repeat(64), signerFingerprint: "e".repeat(64) } })
    return proof
  }
  const checker = createReleaseChecker({
    getDeviceIdentity: () => ({ deviceId: "synthetic-device" }),
    tufClientFactory: ({ deviceIdentity }) => ({
      async syncMetadata() { events.push("sync"); if (failure) throw failure; return latest },
      readCachedMetadata() { events.push("cache"); return currentCache },
      selectRelease(meta, { profileId, channel, component }) {
        assert.equal(meta, latest); assert.equal(profileId, "fixture")
        events.push(channel + "/" + component)
        return products.get(channel + "/" + component) ?? { status: "not-found", release: null }
      },
      async registerDevice() { assert.equal(deviceIdentity.deviceId, "synthetic-device"); events.push("register"); registered = true },
      async claimDek() {
        assert.equal(deviceIdentity.deviceId, "synthetic-device"); events.push("claim")
        if (!registered) throw new KeyClaimError("missing", "DEVICE_NOT_FOUND", 401)
        if (!approved) throw new KeyClaimError("not approved", "DEVICE_UNAUTHORIZED", 403)
        return { dek: Buffer.alloc(32, 1) }
      },
    }),
  })
  return { checker, events, product, setFailure: (code) => { failure = Object.assign(new Error(code), { code }) },
    expire: () => { currentCache = null }, clearFailure: () => { failure = undefined }, approve: () => { approved = true },
    withdraw: (channel, component) => products.delete(channel + "/" + component) }
}

test("one TUF sync feeds all three cards, only from the selected channel", async () => {
  const f = fixture()
  f.product("stable", "panel", "0.4.3")
  f.product("stable", "server", "1.2.3")
  f.product("alpha", "server", "9.8.7")
  const result = await f.checker.check(profile, "stable")
  assert.deepEqual(f.events, ["sync", "stable/panel", "stable/server"])
  assert.equal(result.checkedAt, checkTime)
  assert.equal(result.components.panel.release.target.version, "0.4.3")
  const release = result.components.server.release
  assert.equal(release.target.version, "1.2.3")
  assert.equal(release.title, "1.2.3 test title")
  assert.equal(release.publishedAt, checkTime)
  assert.deepEqual(release.assets.agent, { fileName: "agent.exe", sha256: "c".repeat(64), sizeBytes: 53 })
  assert.equal(release.assets.source.sizeBytes, 42)
  assert.equal((await f.checker.check(profile, "beta")).components.server.status, "not-found")
})

test("confirmation takes the original proof from fresh TUF and pins only the chosen component", async () => {
  const f = fixture()
  const proof = f.product("stable", "server", "1.2.3")
  const { target } = (await f.checker.check(profile, "stable")).components.server.release
  f.product("stable", "panel", "0.4.4")
  const confirmed = await f.checker.confirm(profile, "stable", "server", target)
  assert.deepEqual(confirmed.proof, proof)
  assert.equal(confirmed.dek, null)
  f.product("stable", "server", "1.2.4")
  await assert.rejects(f.checker.confirm(profile, "stable", "server", target), /变化|失效/)
  f.withdraw("stable", "server")
  await assert.rejects(f.checker.confirm(profile, "stable", "server", target), /变化|失效/)
  assert.equal(f.events.filter(e => e === "sync").length, 4)
})

test("network-only fallback retains check time but never confirms from cache", async () => {
  const f = fixture()
  f.product("stable", "server", "1.2.3")
  const { target } = (await f.checker.check(profile, "stable")).components.server.release
  f.setFailure("TUF_UNAVAILABLE")
  const stale = await f.checker.check(profile, "stable")
  assert.equal(stale.components.server.status, "stale")
  assert.equal(stale.checkedAt, checkTime)
  await assert.rejects(f.checker.confirm(profile, "stable", "server", target), { code: "TUF_UNAVAILABLE" })
  f.expire()
  assert.equal((await f.checker.check(profile, "stable")).components.server.status, "error")
  f.setFailure("TUF_ROLLBACK")
  f.events.length = 0
  assert.equal((await f.checker.check(profile, "stable")).components.server.status, "error")
  assert.deepEqual(f.events, ["sync"])
})

test("a negative offline cache cannot report a successful current check", async () => {
  const f = fixture()
  f.setFailure("TUF_UNAVAILABLE")
  const stale = await f.checker.check(profile, "beta")
  assert.equal(stale.components.panel.status, "stale")
  assert.equal(stale.components.server.status, "stale")
  assert.equal(stale.components.server.release, null)
})

test("unauthorized custom config is blocked without an official or GitHub fallback", async () => {
  const f = fixture()
  f.product("stable", "server", "1.2.3")
  const wrong = { ...profile, repositories: { ...profile.repositories, stable: { ...repo, server: "other/server" } } }
  const result = await f.checker.check(wrong, "stable")
  assert.equal(result.components.server.status, "error")
  assert.match(result.components.server.message, /授权/)
  assert.deepEqual(f.events, ["sync"])
})

test("controlled channel registers once, stays locked until approved, and reclaims on confirm", async () => {
  const f = fixture()
  f.product("alpha", "panel", "0.4.3", "key")
  f.product("alpha", "server", "1.2.3", "key")
  const locked = await f.checker.check(profile, "alpha")
  assert.equal(locked.components.panel.status, "locked")
  assert.equal(locked.components.server.status, "locked")
  assert.equal(f.events.filter(e => e === "register").length, 1)
  f.approve()
  const result = await f.checker.check(profile, "alpha")
  const release = result.components.server.release
  assert.equal(result.components.server.status, "available")
  assert.equal(release.assets.agent.encrypted.sizeBytes, 73)
  assert.equal("dek" in release, false)
  const claims = f.events.filter(e => e === "claim").length
  const confirmed = await f.checker.confirm(profile, "alpha", "server", release.target)
  assert.equal(f.events.filter(e => e === "claim").length, claims + 1)
  assert.equal(confirmed.dek.length, 32)
  confirmed.dek.fill(0)
})

test("real signed TUF assembly discovers and confirms with GitHub REST returning 403 or disconnected", async (t) => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "nacho-discovery-tuf-"))
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }))
  const f = createTufFixture()
  const panel = f.target({ version: "0.4.3" })
  const server = f.target({ component: "server", version: "1.2.3" })
  const routes = f.publish({ targetMap: { "fixture/stable/panel": panel, "fixture/stable/server": server } })
  let blockedApi = "403", offline = false
  const requests = []
  const respond = f.fetchFrom(() => routes)
  const checker = createReleaseChecker({ tufClientFactory: createOfficialTufFactory({
    cacheDir, clock: () => defaultTime, openRoot: () => ({ root: f.pinnedRoot }),
    async fetcher(url, options) {
      const { origin, hostname } = new URL(url)
      requests.push(origin)
      if (hostname === "api.github.com" && blockedApi === "403") return new Response(null, { status: 403 })
      if (origin !== "https://maojiu.cc" || offline) throw new TypeError("Synthetic offline response", { cause: { code: "ENETUNREACH" } })
      return respond(url, options)
    },
  }) })
  const first = await checker.check(f.profile, "stable")
  assert.equal(first.components.panel.release.target.version, "0.4.3")
  assert.equal(first.components.server.release.target.version, "1.2.3")
  assert.equal(first.components.server.release.assets.agent.sha256, server.assets.agent.sha256)
  blockedApi = "offline"
  assert.deepEqual(await checker.check(f.profile, "stable"), first)
  assert.deepEqual((await checker.confirm(f.profile, "stable", "server", first.components.server.release.target)).proof, server.publisherProof)
  offline = true
  assert.equal((await checker.check(f.profile, "stable")).components.server.status, "stale")
  assert.ok(requests.length > 0 && requests.every(origin => origin === "https://maojiu.cc"))
})
