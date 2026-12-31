import { readFile, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'

const { name } = JSON.parse(await readFile('package.json', 'utf8'))

const host = await build({
  entryPoints: ['src/index.ts'],
  outfile: 'lib/index.js',
  platform: 'node',
  target: 'node22',
  format: 'esm',
  bundle: true,
  metafile: true,
})

// DSH provides React and its shared primitives. The renderer mounts and removes CSS
// from the module manifest alongside the corresponding plugin registration.
const { outputFiles, metafile: client } = await build({
  entryPoints: ['src/client/index.tsx'],
  outfile: 'lib/client.js',
  platform: 'browser',
  target: 'es2022',
  format: 'cjs',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives/client'],
  bundle: true,
  metafile: true,
  write: false,
})
export const metafiles = [host.metafile, client]
const js = outputFiles.find(file => file.path.endsWith('.js'))
const css = outputFiles.find(file => file.path.endsWith('.css'))
if (!js || !css) throw new Error('Expected the Briefroom client and its stylesheet.')

await writeFile('lib/client.js', `window.__ModuleLoader__.load({
  id: ${JSON.stringify(name)},
  meta: () => ({ stylesheets: { "lib/client.css": { text: () => ${JSON.stringify(css.text)} } } }),
  factory(require) {
    const module = { exports: {} }
    ${js.text}
    return module.exports
  }
})
`)
