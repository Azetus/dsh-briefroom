import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { archive, buildFiles, filename, npm, verifyArchive } from './release.mjs'

const files = await buildFiles()
const output = dirname(archive)
await mkdir(output, { recursive: true })
const stage = await mkdtemp(join(output, '.pack-'))

try {
  for (const [file, contents] of files) {
    const target = join(stage, file)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, contents)
  }
  npm(['pack', '--offline', '--ignore-scripts'], stage)
  verifyArchive(join(stage, filename), files)
  await rename(join(stage, filename), archive)
  console.log(archive)
} finally {
  await rm(stage, { recursive: true, force: true })
}
