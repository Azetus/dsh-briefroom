import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { translateMessage } from '../messages.ts'
import { defaultT, type Translate } from './dictionaries.ts'
import type { LanguageOption } from './settings-draft.ts'
export { defaultT, type Translate } from './dictionaries.ts'

export interface LocaleService {
  register(ns:string,dicts:Record<string,Record<string,string>>):()=>void
  getSnapshot():{active:string;revision:number;locales:readonly LanguageOption[]}
  subscribe(fn:()=>void):()=>void
  bind(ns:string):Translate
}

export const namespace='briefroom'
const Language=createContext({locale:'zh',locales:[] as readonly LanguageOption[],t:defaultT,message:(text:string)=>text})
export const useLocale=()=>useContext(Language)

export function Localization({service,children}:{service:LocaleService;children:ReactNode}) {
  const subscribe=useMemo(()=>(notify:()=>void)=>service.subscribe(notify),[service])
  const snapshot=useSyncExternalStore(subscribe,()=>service.getSnapshot())
  const value=useMemo(()=>{
    // A language pack may have an ID that Intl does not recognize.
    let locale='en'
    try { locale=Intl.getCanonicalLocales(snapshot.active)[0] ?? 'en' } catch { /* format with the fallback */ }
    const translate=service.bind(namespace)
    // The DSH binding itself is stable. Refresh memoized children too.
    const t:Translate=(key,params)=>translate(key,params)
    return {locale,locales:snapshot.locales,t,message:(text:string)=>translateMessage(text,locale)}
  },[snapshot,service])
  return <Language.Provider value={value}>{children}</Language.Provider>
}
