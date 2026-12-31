import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFile, copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { archive, buildFiles, filename, manifestBytes, name, npm, verifyArchive, version } from './release.mjs'

const args = process.argv.slice(2)
if (args.some(arg => arg !== '--dry-run')) {
  throw new Error('Usage: npm run release:stage [-- --dry-run]')
}
// PowerShell's npm.ps1 can consume the separator and pass dry-run via npm config.
const dryRun = args.includes('--dry-run') || process.env.npm_config_dry_run === 'true'
const registry = 'https://registry.npmjs.org/'
const actions = process.env.GITHUB_ACTIONS === 'true'

async function report(message) {
  const text = `${name}@${version} — ${message}`
  console.log(text)
  if (actions && process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, text + '\n\n')
  }
}

async function verifyRelease(snapshot) {
  if (process.env.GITHUB_EVENT_NAME !== 'release') throw new Error('Expected a GitHub Release event')
  const { action, release } = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'))
  if (action !== 'published' || release.draft !== false || release.prerelease !== false ||
      !/^\d+\.\d+\.\d+$/.test(version) || release.tag_name !== `v${version}`) {
    throw new Error(`Staging requires a published stable Release tagged v${version}`)
  }
  const digest = createHash('sha256').update(await readFile(snapshot)).digest('hex')
  if (digest !== process.env.BRIEFROOM_SHA256) throw new Error('Release artifact checksum mismatch')
  const packed = execFileSync('tar', ['-xOf', snapshot, 'package/package.json'])
  if (!packed.equals(manifestBytes)) throw new Error('Release manifest mismatch')
}

async function lookup(path) {
  const response = await fetch(registry + path, {
    headers: { 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(20000),
  })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`npm lookup failed for ${path}: HTTP ${response.status}`)
  return response.json()
}

// Keep the verified bytes stable even if another bundle replaces the original.
const stage = await mkdtemp(join(dirname(archive), '.publish-'))
try {
  const snapshot = join(stage, filename)
  await copyFile(archive, snapshot)
  if (actions) await verifyRelease(snapshot)
  else verifyArchive(snapshot, await buildFiles())
  const id = encodeURIComponent(name)
  // A submission may already have a tag while npm is still scanning the tarball.
  if (await lookup(`${id}/${version}`) || Object.values(await lookup(`-/package/${id}/dist-tags`) ?? {}).includes(version)) {
    await report('Version already published or tagged on npm. Skipped staging.')
  } else {
    try {
      npm(['stage', 'publish', snapshot, '--access=public', '--ignore-scripts', '--registry=' + registry,
        ...(actions ? ['--provenance'] : []), ...(dryRun ? ['--dry-run'] : [])])
    } catch (error) {
      // OIDC cannot list pending stages. Never treat a staging error as success.
      await report(`Staging command failed. Check \`npm stage list ${name}\` locally before retrying.`)
      throw error
    }
    await report(dryRun ? 'Dry run complete. Nothing was uploaded.'
      : `Staged for approval. Review on npmjs.com or with \`npm stage list ${name}\` and approve with 2FA.`)
  }
} finally {
  await rm(stage, { recursive: true, force: true })
}
