import zh from '../locale/persona/zh.json' with {type:'json'}
import en from '../locale/persona/en.json' with {type:'json'}
import ja from '../locale/persona/ja.json' with {type:'json'}
import de from '../locale/persona/de.json' with {type:'json'}
import es from '../locale/persona/es.json' with {type:'json'}
import fr from '../locale/persona/fr.json' with {type:'json'}
import ru from '../locale/persona/ru.json' with {type:'json'}
import pt from '../locale/persona/pt.json' with {type:'json'}
import type { SettingsFields } from './settings.ts'

export const writing = {zh,en,ja,de,es,fr,ru,pt}
export type BuiltinLanguage=keyof typeof writing

// UI locale IDs, names used in older settings, and natural-language tool values.
const aliases:Record<BuiltinLanguage,string[]>={
  zh:['Chinese','Simplified Chinese','Traditional Chinese','中文','汉语','汉語','简体中文','簡體中文','繁體中文','繁体中文','简中','繁中','中文简体','中文繁体'],
  en:['English','英文','英语','英語'],
  ja:['Japanese','日本語','日语','日文','日語'],
  fr:['French','Français','法文','法语'],
  es:['Spanish','Español','西班牙语','西语'],
  de:['German','Deutsch','德文','德语'],
  ru:['Russian','Русский','俄文','俄语'],
  pt:['Portuguese','Português','Português (Brasil)','Brazilian Portuguese','葡萄牙语','葡语'],
}
export function writingLanguage(language:string):BuiltinLanguage {
  const name=language.trim().toLowerCase()
  for(const [id,names] of Object.entries(aliases)){
    if(name===id || name.startsWith(id+'-') || names.some(n=>n.toLowerCase()===name)) return id as BuiltinLanguage
  }
  return 'en'
}

export function outputLanguage(value:string,active:string):string {
  if(value!=='auto') return value
  if(active==='zh') return 'zh-CN'
  if(active==='pt') return 'pt-BR'
  return active || 'en'
}

export function styleInstruction(persona:SettingsFields['persona'],language:string) {
  if(persona.preset==='custom') return persona.text
  return writing[writingLanguage(language)][`persona.${persona.preset}.description`]
}
