"use strict"

const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { sign } = require("node:crypto")
const { createTufClient } = require("../src/tuf-client.cjs")
const { canonicalJson, verifyHttpRequest, wrapDekToPublicKey } = require("../src/envelope-crypto.cjs")
const { createTufFixture, defaultTime, keyPair } = require("./fixtures/tuf.cjs")

const panelKey = "fixture/stable/panel"
const serverKey = "fixture/stable/server"
const alphaKey = "fixture/alpha/panel"
const coordinates = { profileId: "fixture", channel: "stable", component: "panel" }

function setup(t) {
  const f = createTufFixture()
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "nacho-tuf-"))
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }))
  let routes = f.publish({ targetMap: { [panelKey]: f.target() } })
  const normalFetch = f.fetchFrom(() => routes)
  const calls = []
  function client(options) {
    return createTufClient({ origin: "https://updates.test", pinnedRoot: f.pinnedRoot, cacheDir,
      clock: () => defaultTime, fetcher: async (url, params) => {
        calls.push({ url, params })
        return normalFetch(url, params)
      }, ...options })
  }
  return { ...f, client, cacheDir, normalFetch, calls, setRoutes: (next) => { routes = next } }
}

test("concurrent syncs share one TUF transaction; a new client verifies and expires the cached bundle", async (t) => {
  const f = setup(t), client = f.client()
  const [a, b] = await Promise.all([client.syncMetadata(), client.syncMetadata()])
  assert.deepEqual(a, b)
  assert.equal(f.calls.filter(({ url }) => url.endsWith("/timestamp.json")).length, 1)
  assert.equal(a.checkedAt, new Date(defaultTime).toISOString())
  const cached = f.client().readCachedMetadata()
  assert.deepEqual(cached, a)
  assert.equal(client.selectRelease(cached, coordinates).release.version, "2.0.0")
  assert.equal(f.client({ clock: () => defaultTime + 3600_000 }).readCachedMetadata(), null)
})

test("cached root trust is anchored at the packaged pin, and a failed rotation never replaces an accepted bundle", async (t) => {
  const f = setup(t), rotatedKeys = f.buildKeys(2)
  const rotatedRoot = f.root(2, rotatedKeys, f.keys)
  f.setRoutes(f.publish({ version: 2, signer: rotatedKeys, rootChain: [rotatedRoot], targetMap: { [panelKey]: f.target() } }))
  assert.equal((await f.client().syncMetadata()).root.signed.version, 2)
  const before = f.client().readCachedMetadata()
  assert.equal(before.root.signed.version, 2)
  const acceptedBytes = () => fs.readFileSync(path.join(f.cacheDir, "tuf-verified-bundle.json"))
  const beforeBytes = acceptedBytes()
  assert.throws(() => f.client({ pinnedRoot: f.root(1, f.buildKeys("unrelated")) }).readCachedMetadata(),
    { code: "TUF_ROOT_CHAIN_BROKEN" })

  const thirdKeys = f.buildKeys(3)
  const bad = f.publish({ version: 3, signer: thirdKeys, rootChain: [f.root(3, thirdKeys, rotatedKeys)] })
  bad.set("/v1/tuf/3.snapshot.json", Buffer.from("{}"))
  f.setRoutes(bad)
  await assert.rejects(f.client().syncMetadata(), { code: "TUF_HASH_MISMATCH" })
  assert.deepEqual(acceptedBytes(), beforeBytes)
  assert.equal(f.client().readCachedMetadata(), null)
})

test("an authenticated rotated root is retained across outage and restart before metadata commit", async (t) => {
  const f = setup(t), rotatedKeys = f.buildKeys(2)
  const originalBundle = f.publish({ version: 1, targetMap: { [panelKey]: f.target() } })
  f.setRoutes(originalBundle)
  await f.client().syncMetadata()
  f.setRoutes(f.publish({ version: 2, signer: rotatedKeys, rootChain: [f.root(2, rotatedKeys, f.keys)] }))
  const outage = f.client({ fetcher: async (url) => url.endsWith("/timestamp.json") ?
    new Response(null, { status: 503 }) : f.normalFetch(url) })
  await assert.rejects(outage.syncMetadata(), { code: "TUF_UNAVAILABLE" })
  assert.equal(f.client().readCachedMetadata(), null)
  f.setRoutes(originalBundle)
  await assert.rejects(f.client().syncMetadata(), { code: "TUF_BAD_SIGNATURE" })
  f.setRoutes(f.publish({ version: 2, signer: rotatedKeys, targetMap: { [panelKey]: f.target() } }))
  assert.equal((await f.client().syncMetadata()).root.signed.version, 2)
})

test("self-signed orphan in the old root cache is never treated as an anchor", async (t) => {
  const f = setup(t), unrelated = f.buildKeys("other")
  fs.writeFileSync(path.join(f.cacheDir, "tuf-root.json"), JSON.stringify(f.root(3, unrelated)))
  f.setRoutes(f.publish({ version: 3, signer: unrelated }))
  await assert.rejects(f.client().syncMetadata(), { code: "TUF_BAD_SIGNATURE" })
  assert.equal(f.client().readCachedMetadata(), null)
})

test("each role rejects lower versions or conflicting same-version signed digests across rotation", async (t) => {
  const f = setup(t), rotated = f.buildKeys(2)
  f.setRoutes(f.publish({ version: 5, targetMap: { [panelKey]: f.target() } }))
  await f.client().syncMetadata()
  for (const role of ["timestamp", "snapshot", "targets"]) {
    for (const version of [4, 5]) {
      f.setRoutes(f.publish({ version: 6, roleVersions: { [role]: version }, signer: rotated,
        rootChain: [f.root(2, rotated, f.keys)], changes: { [role]: { expires: f.expiration(defaultTime + 1) } } }))
      await assert.rejects(f.client().syncMetadata(), { code: version === 4 ? "TUF_ROLLBACK" : "TUF_EQUIVOCATION" },
        `${role} version ${version} must fail`)
    }
  }
  assert.equal(f.client().readCachedMetadata(), null)
})

test("each verified coordinate is pinned even if not selected, withdrawn, or re-signed after a root change", async (t) => {
  const f = setup(t), rotated = f.buildKeys(2)
  f.setRoutes(f.publish({ targetMap: { [panelKey]: f.target(), [serverKey]: f.target({ component: "server", version: "3.0.0" }) } }))
  await f.client().checkRelease(coordinates)
  f.setRoutes(f.publish({ version: 2 }))
  assert.equal((await f.client().checkRelease(coordinates)).status, "not-found")
  for (const [version, code] of [["2.0.0", "TUF_TARGET_ROLLBACK"], ["3.0.0", "TUF_TARGET_EQUIVOCATION"]]) {
    f.setRoutes(f.publish({ version: 3, signer: rotated, rootChain: [f.root(2, rotated, f.keys)],
      targetMap: { [serverKey]: f.target({ component: "server", version, title: "Changed content" }) } }))
    await assert.rejects(f.client().syncMetadata(), { code })
  }
  assert.equal(f.client().readCachedMetadata(), null)
})

test("TUF projection must match all publisher-signed data and canonical asset/claim routes", async (t) => {
  const f = setup(t)
  for (const mutate of [
    (x) => { x.profileId = "wrong" }, (x) => { x.channel = "stable" }, (x) => { x.component = "server" },
    (x) => { x.releaseId = "b".repeat(64) }, (x) => { x.title = "Changed title" },
    (x) => { x.source.commit = "b".repeat(40) }, (x) => { x.compatibility.minPanelVersion = "1.0.0" },
    (x) => { x.assets.installer.sha256 = "b".repeat(64) },
    (x) => { x.assets.installer.encrypted.cipher = "none" },
    (x) => { x.assets.installer.encrypted.downloadUrl += "?x=1" },
    (x) => { x.keyGrantEndpoint = "/v1/keys/claim?alternate=1" },
  ]) {
    const entry = f.target({ channel: "alpha", access: "key" })
    mutate(entry)
    f.setRoutes(f.publish({ targetMap: { [alphaKey]: entry } }))
    await assert.rejects(f.client().syncMetadata(), { code: /^(TUF_TARGET_|MANIFEST_DIGEST_MISMATCH)/ })
  }
  f.setRoutes(f.publish({ targetMap: { [alphaKey]: f.target({ channel: "alpha", access: "key" }) } }))
  const client = f.client()
  const bundle = await client.syncMetadata()
  assert.equal(client.selectRelease(bundle, { ...coordinates, channel: "alpha" }).release.keyGrantEndpoint, "/v1/keys/claim")
})

test("only transient transport/HTTP is flagged unavailable, and streamed bodies stop at the limit", async (t) => {
  const f = setup(t)
  for (const status of [301, 403, 404, 429, 503]) {
    const client = f.client({ fetcher: (url) => url.endsWith("/timestamp.json") ? new Response(null, { status }) : f.normalFetch(url) })
    await assert.rejects(client.syncMetadata(), (e) => [429, 503].includes(status) ? e.code === "TUF_UNAVAILABLE" : e.code !== "TUF_UNAVAILABLE")
  }
  const network = f.client({ fetcher: async () => { throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }) } })
  await assert.rejects(network.syncMetadata(), { code: "TUF_UNAVAILABLE" })
  const tls = f.client({ fetcher: async () => { throw new TypeError("fetch failed", { cause: { code: "ERR_TLS_CERT_ALTNAME_INVALID" } }) } })
  await assert.rejects(tls.syncMetadata(), { code: "TUF_FETCH_FAILED" })
  let cancelled = false
  const large = f.client({ fetcher: async () => new Response(new ReadableStream({
    pull: (controller) => controller.enqueue(new Uint8Array(300 * 1024)), cancel: () => { cancelled = true },
  })) })
  await assert.rejects(large.syncMetadata(), { code: "TUF_SIZE_LIMIT" })
  assert.equal(cancelled, true)
  assert.throws(() => f.client({ origin: "http://updates.test" }), { code: "TUF_INVALID_ORIGIN" })
  assert.throws(() => f.client({ origin: "https://user@updates.test" }), { code: "TUF_INVALID_ORIGIN" })
  const loopback = f.client({ origin: "http://127.0.0.1:1234", allowHttpLoopback: true })
  assert.equal((await loopback.syncMetadata()).root.signed.version, 1)
})

test("key POST stays at the known route, does not surface server echoes, and has bounded response size", async (t) => {
  const f = setup(t)
  const deviceIdentity = { deviceId: "fixture-device", auth: keyPair(), encryption: keyPair("x25519") }
  f.setRoutes(f.publish({ targetMap: { [alphaKey]: f.target({ channel: "alpha", access: "key" }) } }))
  const client = f.client({ deviceIdentity })
  const meta = await client.syncMetadata()
  const entry = client.selectRelease(meta, { ...coordinates, channel: "alpha" }).release
  await assert.rejects(client.claimDek({ ...entry, keyGrantEndpoint: "/wrong" }, meta), { code: "TUF_TARGET_INVALID" })
  assert.equal(f.calls.filter((call) => call.params.method === "POST").length, 0)

  const post = (response) => f.client({ deviceIdentity, fetcher: (url, opts) => {
    assert.equal(new URL(url).pathname, "/v1/devices/register")
    assert.equal(opts.redirect, "manual")
    assert.ok(opts.signal instanceof AbortSignal)
    const payload = JSON.parse(opts.body)
    assert.equal(payload.deviceId, "fixture-device")
    assert.equal(payload.authPublicKey, deviceIdentity.auth.publicKey)
    assert.equal(Object.hasOwn(payload, "privateKey"), false)
    return response
  } })
  await assert.rejects(post(new Response(JSON.stringify({ ok: false, code: "DEVICE_NOT_FOUND", error: "untrusted echo" }),
    { status: 401 })).registerDevice(), (e) => e.code === "DEVICE_NOT_FOUND" && !e.message.includes("untrusted echo"))
  await assert.rejects(post(new Response(JSON.stringify({ ok: false, code: "CHANNEL_UNAUTHORIZED" }),
    { status: 403 })).registerDevice(), { code: "CHANNEL_UNAUTHORIZED" })
  await assert.rejects(post(new Response("x", { headers: { "Content-Length": "9999999" } })).registerDevice(), { code: "TUF_SIZE_LIMIT" })
})

test("key claim verifies a signed device-bound wrapped grant and rejects withdrawal before POST", async (t) => {
  const f = setup(t)
  const entry = f.target({ channel: "alpha", access: "key" })
  f.setRoutes(f.publish({ targetMap: { [alphaKey]: entry } }))
  const meta = await f.client().syncMetadata()
  const deviceIdentity = { deviceId: "fixture-device", auth: keyPair(), encryption: keyPair("x25519") }
  const expected = Buffer.alloc(32, 0x67)
  let wrongBinding = false, postCount = 0
  const client = f.client({ deviceIdentity, fetcher: async (url, request) => {
    assert.equal(new URL(url).pathname, "/v1/keys/claim")
    assert.deepEqual(JSON.parse(request.body), {
      releaseId: entry.releaseId, channel: "alpha", component: "panel", version: "2.0.0",
    })
    verifyHttpRequest({ method: request.method, path: "/v1/keys/claim", timestamp: request.headers["X-Nacho-Timestamp"],
      nonce: request.headers["X-Nacho-Nonce"], bodyBytes: request.body, signatureBase64: request.headers["X-Nacho-Signature"],
      publicKey: deviceIdentity.auth.publicKey, now: defaultTime })
    const associated = { deviceId: wrongBinding ? "another-device" : deviceIdentity.deviceId,
      releaseId: entry.releaseId, manifestSha256: entry.releaseId, grantVersion: 1 }
    const grant = { ...associated, schemaVersion: 6, issuedAt: new Date(defaultTime).toISOString(), expiresAt: f.expiration(),
      wrappedDek: wrapDekToPublicKey(expected, deviceIdentity.encryption.publicKey, associated) }
    const [keyid, key] = f.keys.targets
    const signature = { keyid, sig: sign(null, canonicalJson(grant), key.privateKey).toString("base64") }
    postCount++
    return new Response(JSON.stringify({ ok: true, data: { grant, signature } }))
  } })
  const { dek } = await client.claimDek(entry, meta)
  assert.deepEqual(dek, expected)
  dek.fill(0)
  wrongBinding = true
  await assert.rejects(client.claimDek(entry, meta), { code: "GRANT_BINDING_MISMATCH" })
  f.setRoutes(f.publish({ version: 2, targetMap: {} }))
  await f.client().syncMetadata()
  await assert.rejects(client.claimDek(entry, meta), { code: "TUF_TARGET_INVALID" })
  assert.equal(postCount, 2)
})

test("read-only metadata cannot mutate the pinned root shared between sync callers", async (t) => {
  const f = setup(t), client = f.client()
  const meta = await client.syncMetadata()
  assert.throws(() => { meta.root.signed.roles.root.threshold = 100 }, TypeError)
  assert.equal((await client.syncMetadata()).root.signed.roles.root.threshold, 1)
})

test("stalled metadata body is aborted and does not become an unbounded read", async (t) => {
  const f = setup(t)
  let cancelled = false
  const heartbeat = setInterval(() => {}, 25)
  t.after(() => clearInterval(heartbeat))
  const client = f.client({ requestTimeoutMs: 30, fetcher: async () =>
    new Response(new ReadableStream({ cancel: () => { cancelled = true } })) })
  await assert.rejects(client.syncMetadata(), { code: "TUF_UNAVAILABLE" })
  assert.equal(cancelled, true)
})
