import rzh from '../../locale/reader/zh.json' with {type:'json'}
import ren from '../../locale/reader/en.json' with {type:'json'}
import rja from '../../locale/reader/ja.json' with {type:'json'}
import rde from '../../locale/reader/de.json' with {type:'json'}
import res from '../../locale/reader/es.json' with {type:'json'}
import rfr from '../../locale/reader/fr.json' with {type:'json'}
import rru from '../../locale/reader/ru.json' with {type:'json'}
import rpt from '../../locale/reader/pt.json' with {type:'json'}
import szh from '../../locale/settings/zh.json' with {type:'json'}
import sen from '../../locale/settings/en.json' with {type:'json'}
import sja from '../../locale/settings/ja.json' with {type:'json'}
import sde from '../../locale/settings/de.json' with {type:'json'}
import ses from '../../locale/settings/es.json' with {type:'json'}
import sfr from '../../locale/settings/fr.json' with {type:'json'}
import sru from '../../locale/settings/ru.json' with {type:'json'}
import spt from '../../locale/settings/pt.json' with {type:'json'}
import { writing } from '../languages.ts'
import { messageDictionaries } from '../messages.ts'

export const dictionaries={
  zh:{...writing.zh,...rzh,...szh,...messageDictionaries.zh},
  en:{...writing.en,...ren,...sen,...messageDictionaries.en},
  ja:{...writing.ja,...rja,...sja,...messageDictionaries.ja},
  de:{...writing.de,...rde,...sde,...messageDictionaries.de},
  es:{...writing.es,...res,...ses,...messageDictionaries.es},
  fr:{...writing.fr,...rfr,...sfr,...messageDictionaries.fr},
  ru:{...writing.ru,...rru,...sru,...messageDictionaries.ru},
  pt:{...writing.pt,...rpt,...spt,...messageDictionaries.pt},
}
export type Translate=(key:string,params?:Record<string,unknown>)=>string

export const defaultT:Translate=(key,params)=>{
  const text=(dictionaries.zh as Record<string,string>)[key] ?? key
  return params ? text.replace(/\{(\w+)\}/g,(match,name)=>name in params ? String(params[name]) : match) : text
}
