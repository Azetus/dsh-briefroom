import type { Context } from '@deepseek-ai/cordis'

interface Forms {
  describe(options:{redactSecrets:true}):Array<{ns:string;value?:{preference?:unknown}}>
}

export function localeId(input:unknown) {
  return typeof input==='string' && input.length<=40 && /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(input) ? input : undefined
}

// A schedule may run with no client attached. Read DSH's live, explicit
// preference at dispatch time. Never depend on a previous visitor's browser.
export function hostLocale(ctx:Context):string {
  try {
    const forms:Forms|undefined=ctx.get('settings')
    const language=localeId(forms?.describe({redactSecrets:true}).find(row=>row.ns==='locale')?.value?.preference)
    if(language) return language
  } catch { /* A headless profile need not expose configuration forms. */ }
  const system=Intl.DateTimeFormat().resolvedOptions().locale.split('-')[0]
  return ['en','zh','ja','de','es','fr','ru','pt'].includes(system) ? system : 'en'
}
