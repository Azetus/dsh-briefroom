import { readFileSync } from 'node:fs'

// The source module and the bundled lib/index.js both sit one level below
// the package root. These passive guides never enter DSH's skill catalog.
export function guidance(name:'interest-observation'|'interest-review') {
  try {
    return readFileSync(new URL('../guidance/'+name+'.md',import.meta.url),'utf8').trim()
  } catch {
    // Missing guidance must not prevent reading, publishing or answering.
    return ''
  }
}
