import zh from '../locale/settings/zh.json' with {type:'json'}
import en from '../locale/settings/en.json' with {type:'json'}
import ja from '../locale/settings/ja.json' with {type:'json'}
import de from '../locale/settings/de.json' with {type:'json'}
import es from '../locale/settings/es.json' with {type:'json'}
import fr from '../locale/settings/fr.json' with {type:'json'}
import ru from '../locale/settings/ru.json' with {type:'json'}
import pt from '../locale/settings/pt.json' with {type:'json'}
import type { BuiltinLanguage } from './languages.ts'

// Only literal preset names are interchangeable. Keep the two dimensions
// separate so that a custom topic named "International" stays a topic.
function aliases(...keys:(keyof typeof zh)[]) {
  const index=new Map<string,{key:keyof typeof zh;labels:Set<string>;pattern:RegExp}>()
  for(const key of keys) {
    const labels=new Set([zh,en,ja,de,es,fr,ru,pt].map(dict=>dict[key].normalize('NFKC').toLowerCase()))
    const terms=[...labels].map(label=>{
      const literal=label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
      // CJK words can run together. Elsewhere avoid e.g. "national" in
      // "international" and "sport" in "transport", including Cyrillic.
      if(/[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]/u.test(label)) return literal
      return `(?<![\\p{L}\\p{M}\\p{N}_])${literal}(?![\\p{L}\\p{M}\\p{N}_])`
    })
    const group={key,labels,pattern:new RegExp(terms.join('|'),'u')}
    for(const label of labels) index.set(label,group)
  }
  return index
}

const presets={
  regions:aliases('settings.domestic','settings.international'),
  topics:aliases('settings.tech','settings.finance','settings.geo','settings.games',
    'settings.movies','settings.sports','settings.culture','settings.science'),
}

// Settings store the original preset IDs. Translate only those exact values
// for the assignment, leaving every free-form label in the reader's words.
export function scopeLabels(values:string[],dimension:keyof typeof presets,language:BuiltinLanguage) {
  const dictionary={zh,en,ja,de,es,fr,ru,pt}[language]
  return values.map(value=>{
    const key=presets[dimension].get(value)?.key
    return key && zh[key]===value ? dictionary[key] : value
  })
}

// Callers retain their existing normalization (including URL handling) and
// literal matching behavior for free-form keywords. Never rewrite saved data.
export function containsScope(text:string,key:string,dimension:keyof typeof presets) {
  return presets[dimension].get(key)?.pattern.test(text) ?? text.includes(key)
}

export function sameTopic(label:string,key:string) {
  return label===key || presets.topics.get(key)?.labels.has(label)===true
}

// Cross-language presets and whole words for free-form research topics.
// Short topics such as "AI" must not match "claim" or "rail".
export function matchesTopic(query:string,topic:string) {
  const preset=presets.topics.get(topic)
  if(preset) return preset.pattern.test(query)
  if(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(topic)) return query.includes(topic)
  const words=(text:string)=>text.match(/[\p{L}\p{N}]{2,}/gu) ?? []
  const tokens=new Set(words(query))
  return words(topic).some(word=>tokens.has(word))
}
