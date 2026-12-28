import zh from '../locale/messages/zh.json' with {type:'json'}
import en from '../locale/messages/en.json' with {type:'json'}
import ja from '../locale/messages/ja.json' with {type:'json'}
import de from '../locale/messages/de.json' with {type:'json'}
import es from '../locale/messages/es.json' with {type:'json'}
import fr from '../locale/messages/fr.json' with {type:'json'}
import ru from '../locale/messages/ru.json' with {type:'json'}
import pt from '../locale/messages/pt.json' with {type:'json'}

export const messageDictionaries={zh,en,ja,de,es,fr,ru,pt}
type MessageKey=keyof typeof en
type Locale=keyof typeof messageDictionaries
type Args=Record<string,string>

export function messageLanguage(locale:string):Locale {
  const id=locale.toLowerCase().split(/[-_]/,1)[0]
  return Object.hasOwn(messageDictionaries,id) ? id as Locale : 'en'
}

function format(locale:Locale,key:MessageKey,args:Args) {
  const template=messageDictionaries[locale][key]
  return template.replace(/\{(\w+)\}/g,(_,token)=>args[token])
}

// DSH resolves displayReason per client, including when an approval is still
// open during a UI language change. The Host also needs a plain fallback.
export function approvalText(key:string,locale:string,args:Args={}) {
  const id='messages.approval.'+key
  return Object.hasOwn(en,id) ? format(messageLanguage(locale),id as MessageKey,args) : key
}

// Legacy Host errors and durable receipts are plain strings. Recognize whole
// system messages only. Captured values are opaque, even if they contain
// another translation token, a dollar sign, or the text of a known message.
const fixed=new Map<string,MessageKey>()
const dynamic:{key:MessageKey;pattern:RegExp}[]=[]
for (const key of Object.keys(zh) as MessageKey[]) {
  if(key.startsWith('messages.approval.')) continue
  const source=zh[key]
  if(!source.includes('{')) fixed.set(source,key)
  else {
    const pieces=source.split(/\{(\w+)\}/g)
    const pattern=pieces.map((s,i)=>i%2 ? '(?<'+s+'>.+?)' : s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('')
    dynamic.push({key,pattern:new RegExp('^'+pattern+'$','su')})
  }
}

export function translateMessage(text:string,locale:string) {
  const lang=messageLanguage(locale)
  if(lang==='zh') return text
  const key=fixed.get(text)
  if(key) return messageDictionaries[lang][key]
  for(const {key,pattern} of dynamic){
    const match=pattern.exec(text)
    if(match?.groups) return format(lang,key,match.groups)
  }
  return text
}
