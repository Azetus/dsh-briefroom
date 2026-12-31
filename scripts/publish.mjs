import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { archive, filename, name, npm, verifyArchive, version } from './release.mjs'

const args = process.argv.slice(2)
if (args.some(arg => arg !== '--dry-run')) {
  throw new Error('Usage: npm run release:publish [-- --dry-run]')
}
// PowerShell's npm.ps1 can consume the separator and pass dry-run via npm config.
const dryRun = args.includes('--dry-run') || process.env.npm_config_dry_run === 'true'
const registry = 'https://registry.npmjs.org/'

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
  verifyArchive(snapshot)
  const id = encodeURIComponent(name)
  // A submission may already have a tag while npm is still scanning the tarball.
  if (await lookup(`${id}/${version}`) || Object.values(await lookup(`-/package/${id}/dist-tags`) ?? {}).includes(version)) {
    throw new Error(`${name}@${version} already exists or is pending on npm`)
  }
  console.log(`No existing version or pending tag found for ${name}@${version}`)
  npm(['publish', snapshot, '--access=public', '--tag=latest', '--ignore-scripts', '--registry=' + registry,
    ...(dryRun ? ['--dry-run'] : [])])
  console.log(dryRun ? 'Dry run complete. Nothing was published.' : `Submitted ${name}@${version} to npm.`)
} finally {
  await rm(stage, { recursive: true, force: true })
}
