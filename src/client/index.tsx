import type { Context } from '@deepseek-ai/cordis'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SidebarPanelIconOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { Newspaper } from 'lucide-react'
import { Connected } from './Connected.tsx'
import { Settings } from './Settings.tsx'
import { dictionaries } from './dictionaries.ts'
import { Localization, namespace, useLocale, type LocaleService } from './i18n.tsx'

// The plugin manager is optional. Declare only the view it passes to bundle
// settings so the reading panel also works on hosts without that package.
declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    'plugins.bundle.config': { kind: 'keyed'; scope: 'root'; owner: { readonly view: 'page' | 'summary' } }
  }
}

export const inject = ['slots', 'layout', 'uiWorkspace', 'locale']
const panelId = 'briefroom' as MainPanelId

function BriefroomIcon({ size }: SidebarPanelIconOwnerProps) {
  return <Newspaper size={size} strokeWidth={1.75} aria-hidden="true" />
}

function Summary() {
  return <>{useLocale().t('plugin.summary')}</>
}

export function apply(ctx: Context): void {
  const locale:LocaleService=ctx.get('locale')
  ctx.effect(()=>locale.register(namespace,dictionaries))
  const hash = globalThis.location?.hash
  let openOnLoad = hash === '#briefroom' || hash === '#briefroom/settings' || hash === '#briefroom/settings/slots'
  ctx.slots.inject('main', () => {
    const dispose = ctx.slots.register({
      name: 'main', key: panelId,
      inject: () => ({
        onOpen: (sessionId: string) => ctx.uiWorkspace.openSession(sessionId as Parameters<typeof ctx.uiWorkspace.openSession>[0]),
        onAsk: (prompt: string) => ctx.uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'append' }),
      }),
    }, props=><Localization service={locale}><Connected {...props}/></Localization>)
    if (openOnLoad) {
      openOnLoad = false
      ctx.layout.selectPanel(panelId)
    }
    return dispose
  })
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: panelId, order: 30, label: 'Briefroom',
  }, BriefroomIcon))
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: 'dsh-briefroom',
  }, ({view})=><Localization service={locale}>{view==='page'?<Settings/>:<Summary/>}</Localization>))
}
