#!/usr/bin/env node
// Hands the prepared content from the prepare job to the publishing jobs
// (docs/frozen/SCMDB_LIVE_PUBLICATION_V1.md, SLP-14). The repository is public and
// so are its workflow artifacts; therefore only an encrypted package leaves a job.
//
// The encryption is CMS (RFC 5652) of the preinstalled `openssl`: AES-256-GCM, the
// key wrapped with RSA-OAEP for the certificate of each target. Sealing needs no
// secret. Like publish.mjs this file needs no installed npm package.
//
// node scripts/scmdb-publish/package.mjs seal --dir <folder of prepare.mjs> --out <file>
//   Environment: TARGETS ("develop" or "develop,production"), SCMDB_PACKAGE_CERT_DEVELOP,
//   SCMDB_PACKAGE_CERT_PRODUCTION (PEM certificates, public). Writes package_sha256 to GITHUB_OUTPUT.
// node scripts/scmdb-publish/package.mjs open --in <file> --dir <folder> --expect-sha256 <package_sha256>
//   Environment: SCMDB_PACKAGE_KEY (PEM private key of this target).

import { spawnSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { gunzipSync, gzipSync } from 'node:zlib'
import { serializeSyncPayload } from './payload-hash.mjs'
import { PublicError, publicMessage, publicVersion } from './public-message.mjs'

const RECIPIENTS = { develop: ['DEVELOP'], 'develop,production': ['DEVELOP', 'PRODUCTION'] }
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

// What openssl says is never shown: it may name parts of its input.
function openssl(args, failure) {
  const { status } = spawnSync('openssl', args, { stdio: 'ignore' })
  if (status !== 0) throw new PublicError(failure)
}

/** Files with key material or readable content exist only as long as openssl runs. */
async function temporary(work) {
  const dir = await mkdtemp(path.join(tmpdir(), 'scmdb-package-'))
  try {
    return await work(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function certificate(target, pem) {
  let parsed
  try { parsed = new X509Certificate(pem ?? '') } catch { throw new PublicError(`SCMDB_PACKAGE_NOT_CONFIGURED: SCMDB_PACKAGE_CERT_${target} is not a certificate`) }
  const { asymmetricKeyType: type, asymmetricKeyDetails: details } = parsed.publicKey
  if (type !== 'rsa' || details.modulusLength < 3072) throw new PublicError(`SCMDB_PACKAGE_NOT_CONFIGURED: SCMDB_PACKAGE_CERT_${target} needs an RSA key of at least 3072 bits`)
  return parsed
}

/** Returns the SHA-256 of the readable package. It covers the content and the manifest and goes to every target. */
export async function seal({ dir, out, targets, certificates }) {
  const names = RECIPIENTS[targets]
  if (!names) throw new PublicError('SCMDB_PACKAGE_TARGETS_INVALID')
  const parsed = names.map(name => certificate(name, certificates[name]))
  if (new Set(parsed.map(c => c.publicKey.export({ type: 'spki', format: 'pem' }))).size !== parsed.length) {
    throw new PublicError('SCMDB_PACKAGE_NOT_CONFIGURED: both targets have the same key')
  }
  const plain = gzipSync(JSON.stringify({
    manifest: JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8')),
    content: await readFile(path.join(dir, 'content.json'), 'utf8'),
    // The reference for the desktop, if this run has one. It holds no game data.
    reference: await readFile(path.join(dir, 'reference.json'), 'utf8').then(JSON.parse, error => {
      if (error.code === 'ENOENT') return undefined
      throw error
    }),
  }))
  await temporary(async work => {
    const file = name => path.join(work, name)
    await writeFile(file('plain'), plain, { mode: 0o600 })
    const recipients = []
    for (const [i, c] of parsed.entries()) {
      await writeFile(file(`${i}.crt`), c.toString())
      recipients.push('-recip', file(`${i}.crt`), '-keyopt', 'rsa_padding_mode:oaep', '-keyopt', 'rsa_oaep_md:sha256')
    }
    openssl(['cms', '-encrypt', '-binary', '-aes-256-gcm', '-outform', 'DER', '-in', file('plain'), '-out', path.resolve(out), ...recipients],
      'SCMDB_PACKAGE_SEAL_FAILED')
  })
  return sha256(plain)
}

/** Writes content.json and manifest.json as prepare.mjs did, or nothing. */
export async function open({ file, dir, expected, key }) {
  if (!/^[0-9a-f]{64}$/.test(expected ?? '')) throw new PublicError('SCMDB_PACKAGE_CHECKSUM_MISSING')
  if (!key) throw new PublicError('SCMDB_PACKAGE_NOT_CONFIGURED: SCMDB_PACKAGE_KEY is missing')
  const plain = await temporary(async work => {
    const [keyFile, plainFile] = ['key', 'plain'].map(name => path.join(work, name))
    await writeFile(keyFile, `${key.trim()}\n`, { mode: 0o600 })
    openssl(['cms', '-decrypt', '-binary', '-inform', 'DER', '-in', path.resolve(file), '-inkey', keyFile, '-passin', 'pass:', '-out', plainFile],
      'SCMDB_PACKAGE_OPEN_FAILED: wrong key or damaged package')
    return readFile(plainFile)
  })
  if (sha256(plain) !== expected) throw new PublicError('SCMDB_PACKAGE_CHECKSUM_MISMATCH')
  const { manifest, content, reference } = JSON.parse(gunzipSync(plain).toString('utf8'))
  if (serializeSyncPayload(JSON.parse(content)).sha256 !== manifest.content_sha256) throw new PublicError('SCMDB_PACKAGE_CONTENT_MISMATCH')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'content.json'), content)
  await writeFile(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  if (reference) await writeFile(path.join(dir, 'reference.json'), JSON.stringify(reference))
  return manifest
}

async function main() {
  const { values, positionals: [command] } = parseArgs({ allowPositionals: true, options: {
    dir: { type: 'string' }, out: { type: 'string' }, in: { type: 'string' }, 'expect-sha256': { type: 'string' },
  } })
  const env = process.env
  if (command === 'seal' && values.dir && values.out) {
    const sum = await seal({ dir: values.dir, out: values.out, targets: env.TARGETS,
      certificates: { DEVELOP: env.SCMDB_PACKAGE_CERT_DEVELOP, PRODUCTION: env.SCMDB_PACKAGE_CERT_PRODUCTION } })
    if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, `package_sha256=${sum}\n`)
    console.log(`Sealed for ${env.TARGETS}. Package SHA-256: ${sum}`)
  } else if (command === 'open' && values.in && values.dir) {
    const manifest = await open({ file: values.in, dir: values.dir, expected: values['expect-sha256'], key: env.SCMDB_PACKAGE_KEY })
    console.log(`Opened: ${publicVersion(manifest.version)}. Package SHA-256: ${values['expect-sha256']}`)
  } else throw new PublicError('USAGE: seal --dir --out, or open --in --dir --expect-sha256')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(async error => {
    const message = publicMessage(error)
    console.error(message)
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `## Package\n\nFAILED: ${message}\n`)
    process.exitCode = 1
  })
}
