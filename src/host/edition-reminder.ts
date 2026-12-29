import { contextMessage, type Editor, type EditionControl } from './edition-control.ts'

// inject queues a next-step context without waking an idle editor. Only our
// own unclaimed message can be removed on handover or publication.
export function editorReminder(root:Editor,control:EditionControl) {
  let pending:string|undefined
  const withdraw=()=>{
    if(pending && root.inbox.nextStep?.some(m=>m.id===pending && m.source.kind==='briefroom-context')) {
      try {root.inbox.remove(pending)} catch { /* The editor may already be detached. */ }
    }
    pending=undefined
  }
  const send=()=>{
    if(!control.active || !control.waiting || !root.inject) return
    const message=contextMessage('Briefroom schedule update: another briefing is queued. Consider filing this one soon using verified material and member reports. Resolve essential uncertainties. Decide whether to wait for members or close optional work. Keep this issue’s original coverage.')
    pending=message.id
    try {root.inject(message)} catch {pending=undefined}
  }
  control.withdraw=withdraw
  control.remind=send
  send()
  return ()=>{
    withdraw()
    control.withdraw=undefined
    control.remind=undefined
  }
}
