"use strict"
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const { createReleaseHttp } = require("../src/release-http.cjs")
const { sha256 } = require("../src/release-manifest.cjs")

test("GitHub transport downloads only signed-size bytes from approved release CDN redirects", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nacho-release-cdn-"))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const output = path.join(directory, "payload")
  const artifact = "https://github.com/test/repo/releases/download/v1.0.0/payload"
  const payload = Buffer.from("signed original bytes")
  const asset = { sizeBytes: payload.length, sha256: sha256(payload) }
  const hits = []
  let redirect = "https://release-assets.githubusercontent.com/payload"
  const http = createReleaseHttp({ async fetcher(url, options) {
    hits.push(url)
    assert.equal(options.credentials, "omit")
    return url === artifact
      ? new Response(null, { status: 302, headers: { location: redirect } })
      : new Response(payload)
  } })
  await http.download(artifact, output, asset)
  assert.deepEqual(fs.readFileSync(output), payload)
  assert.deepEqual(hits, [artifact, redirect])
  await assert.rejects(http.download(artifact, output + "-bad", { ...asset, sha256: "b".repeat(64) }), /SHA-256/)
  assert.equal(fs.existsSync(output + "-bad"), false)
  redirect = "https://api.github.com/repos/test/repo/releases"
  hits.length = 0
  await assert.rejects(http.download(artifact, output + "-redirect", asset), /未授权地址/)
  assert.deepEqual(hits, [artifact])
})
