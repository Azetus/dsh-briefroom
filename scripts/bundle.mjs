import { execFileSync } from 'node:child_process'
import { copyFile, glob, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const { scripts, devDependencies, ...manifest } = JSON.parse(await readFile('package.json', 'utf8'))
const output = resolve('bundles')
await mkdir(output, { recursive: true })
const stage = await mkdtemp(join(output, '.pack-'))

try {
  // Stage only the files shipped to DSH. Fail if a required entry is missing.
  for (const pattern of [...manifest.files, 'README.md', 'LICENSE']) {
    const files = await Array.fromAsync(glob(pattern))
    if (!files.length) throw new Error(`Missing bundle input: ${pattern}`)
    for (const file of files) {
      const target = join(stage, file)
      await mkdir(dirname(target), { recursive: true })
      await copyFile(file, target)
    }
  }
  await writeFile(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')

  // Use the npm CLI that launched this script, including on Windows.
  execFileSync(process.execPath, [process.env.npm_execpath, 'pack', '--offline', '--ignore-scripts'], {
    cwd: stage, stdio: 'inherit',
  })
  const filename = `${manifest.name}-${manifest.version}.tgz`
  const archive = join(output, filename)
  await rename(join(stage, filename), archive)
  console.log(archive)
} finally {
  await rm(stage, { recursive: true, force: true })
}
