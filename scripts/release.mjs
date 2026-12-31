import { execFileSync } from 'node:child_process'
import { glob, readFile, readdir } from 'node:fs/promises'
import { join, posix } from 'node:path'

// esbuild also lists inputs that were fully tree-shaken. Include only packages
// that contributed bytes, resolving the innermost installed copy for each input.
async function thirdPartyNotices(metafiles) {
  const roots = new Set()
  for (const { outputs } of metafiles) {
    for (const { inputs } of Object.values(outputs)) {
      for (const [file, { bytesInOutput }] of Object.entries(inputs)) {
        if (!bytesInOutput) continue
        const root = file.match(/^((?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+)/)?.[1]
        if (root) roots.add(root)
      }
    }
  }

  const sections = []
  for (const root of roots) {
    const { name, version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    const names = (await readdir(root)).filter(file => /^(licen[cs]e|copying|notice)\b/i.test(file)).sort()
    if (!names.some(file => /^(licen[cs]e|copying)\b/i.test(file))) {
      throw new Error(`Missing third-party license for ${name}@${version}`)
    }
    const texts = []
    for (const file of names) {
      const text = (await readFile(join(root, file), 'utf8')).trim()
      if (!text) throw new Error(`Empty third-party notice: ${root}/${file}`)
      texts.push(text)
    }
    sections.push([`${name}@${version}`, ...texts].join('\n\n'))
  }
  if (!sections.length) throw new Error('No bundled dependencies found in the build metadata')
  console.log(`Third-party notices: ${sections.length} bundled packages`)
  return Buffer.from(['Third-party notices for dsh-briefroom', ...sections.sort()].join('\n\n========\n\n') + '\n')
}

const { private: isPrivate, scripts, devDependencies, ...manifest } = JSON.parse(await readFile('package.json', 'utf8'))
if (isPrivate !== true || manifest.name !== 'dsh-briefroom') throw new Error('Expected the private dsh-briefroom project')
export const { name, version } = manifest
export const filename = `${name}-${version}.tgz`
export const archive = join('bundles', filename)

export const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n')

// The OIDC job checks the already-verified artifact without loading build dependencies.
export async function buildFiles() {
  const { metafiles } = await import('./build.mjs')
  const files = new Map([['package.json', manifestBytes]])
  for (const pattern of manifest.files) {
    if (pattern === 'THIRD_PARTY_NOTICES.txt') {
      files.set(pattern, await thirdPartyNotices(metafiles))
      continue
    }
    const matches = await Array.fromAsync(glob(pattern))
    if (!matches.length) throw new Error(`Missing bundle input: ${pattern}`)
    for (const path of matches) {
      const key = path.replaceAll('\\', '/')
      if (key.startsWith('docs/') || key.startsWith('../') || posix.isAbsolute(key) || files.has(key)) {
        throw new Error(`Unexpected bundle input: ${key}`)
      }
      files.set(key, await readFile(path))
    }
  }
  for (const key of ['LICENSE', 'README.md', 'README.zh.md', 'THIRD_PARTY_NOTICES.txt', 'cordis.patch.yml', 'lib/index.js', 'lib/client.js']) {
    if (!files.get(key)?.length) throw new Error(`Missing or empty release file: ${key}`)
  }
  return files
}

export function verifyArchive(path, files) {
  const entries = execFileSync('tar', ['-tf', path], { encoding: 'utf8' }).trimEnd().split(/\r?\n/)
  const expected = [...files.keys()].map(key => 'package/' + key).sort()
  if (entries.length !== expected.length || entries.sort().some((item, i) => item !== expected[i])) {
    throw new Error(`Unexpected file list in ${path}. Run npm run bundle.`)
  }
  for (const [key, content] of files) {
    const actual = execFileSync('tar', ['-xOf', path, 'package/' + key], { maxBuffer: content.length + 1024 })
    if (!actual.equals(content)) throw new Error(`Stale or modified ${key} in ${path}. Run npm run bundle.`)
  }
  console.log(`Verified ${files.size} files for ${name}@${version}`)
}

export function npm(args, cwd) {
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, stdio: 'inherit' })
}
