import { contextMessage, type Editor, type EditionControl } from './edition-control.ts'

// inject queues a next-step context without waking an idle editor. Only our
// own unclaimed message can be removed on handover or publication.
export function editorReminder(root:Editor,control:EditionControl) {
  let remaining=15*60*1000
  let started=0
  let timer:ReturnType<typeof setTimeout>|undefined
  let paused=false
  let elapsed=false
  let scheduled=false
  let pending:{id:string;time:boolean;queue:boolean}|undefined
  const remove=()=>{
    if(pending && [root.inbox.nextStep,root.inbox.nextTurn].some(queue=>
      queue?.some(m=>m.id===pending?.id && m.source.kind==='briefroom-context'))) {
      try {
        root.inbox.remove(pending.id)
        // An unclaimed schedule hint and time reminder can share one message.
        if(pending.time) elapsed=false
        if(pending.queue) scheduled=false
      } catch { /* The editor may already be detached. */ }
    }
    pending=undefined
  }
  const pause=()=>{
    if(timer===undefined) return
    clearTimeout(timer)
    timer=undefined
    remaining=Math.max(0,remaining-Math.max(0,Date.now()-started))
  }
  const update=(afterAnswer=false)=>{
    if(!control.active || paused) {pause();return}
    if(remaining && timer===undefined) {
      started=Date.now()
      timer=setTimeout(()=>{
        timer=undefined
        remaining=0
        update()
      },remaining)
    }
    if(!root.inject || ((remaining || elapsed) && (!control.waiting || scheduled))) return
    // DSH forbids another append while session/event is dispatching the
    // answer or approval. Resume the clock now and write after dispatch.
    if(afterAnswer) {
      queueMicrotask(()=>{if(control.remind===update) update()})
      return
    }
    remove()
    const time=!remaining && !elapsed
    const queue=control.waiting && !scheduled
    const message=contextMessage([
      time && 'Briefroom has spent about 15 minutes on this briefing.',
      queue && 'Another scheduled briefing is queued. Keep this issue’s original coverage.',
      'Please consider filing soon. Review verified material and member reports. Narrow, qualify or omit uncertain stories and leave optional depth for reader questions. Continue essential checks as needed. You decide when to file and whether to wait for members or close side investigations.',
    ].filter(Boolean).join(' '))
    pending={id:message.id,time,queue}
    control.reminders.add(message.id)
    elapsed ||= time
    scheduled ||= queue
    try {root.inject(message)} catch {
      pending=undefined
      control.reminders.delete(message.id)
      if(time) elapsed=false
      if(queue) scheduled=false
    }
  }
  control.withdraw=()=>{pause();remove()}
  control.remind=update
  update()
  return {
    approval(waiting:boolean) {
      if(paused===waiting) return
      paused=waiting
      update(!waiting)
    },
    dispose() {
      control.withdraw?.()
      // During plugin shutdown the persistent listener may already be gone.
      if(control.reminders.size) void root.whenIdle().then(()=>{
        for(const input of [...root.inbox.nextTurn,...root.inbox.nextStep ?? []]) {
          if(input.source.kind==='briefroom-context' && control.reminders.has(input.id)) root.inbox.remove(input.id)
        }
      }).catch(()=>{})
      control.withdraw=undefined
      control.remind=undefined
    },
  }
}
