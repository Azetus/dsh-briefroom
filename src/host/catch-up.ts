import type { DeliveryState, SettingsDocument, SettingsSlot } from '../settings.ts'
import type { Receipt } from './deliveries.ts'

const hour=3_600_000
const day=24*hour
const limit=4*hour

export function isCatchUp(row:Receipt) {
  // A punctual delivery does not become a catch-up while waiting for an editor.
  return !row.manual && row.receivedAt-Date.parse(row.scheduledAt)>=60_000
}

// Project a wall clock onto UTC for calendar arithmetic only. The native
// target, unlike the HH:mm editor, retains seconds and milliseconds.
function clock(timeZone:string) {
  const format=new Intl.DateTimeFormat('en-GB',{
    timeZone,year:'numeric',month:'2-digit',day:'2-digit',hourCycle:'h23',hour:'2-digit',minute:'2-digit',
  })
  return (at:number)=>{
    const parts=Object.fromEntries(format.formatToParts(at).map(p=>[p.type,Number(p.value)]))
    return Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute)+at%60_000
  }
}

function matches(slot:SettingsSlot,wall:number,target:number) {
  const date=new Date(wall)
  return slot.days.includes(date.getUTCDay() || 7) && wall%day===target%day
}

// Before DSH advances a different task, its nextAt can still be days old.
// Only an occurrence within eight hours of S can shorten the four-hour window.
function pending(slot:SettingsSlot,floor:number,due:number) {
  if (floor>=due) return floor
  const local=clock(slot.timeZone)
  const target=local(floor)
  const end=due+2*limit
  // Check both offsets around a transition. Like DSH, skip missing local
  // times and use only the first instant of a repeated wall-clock time.
  const offsets=[...new Set([due-day,due,end].map(t=>local(t)-t))].sort((a,b)=>b-a)
  for (let wall=Math.floor(local(due)/day)*day+target%day;wall<=local(end);wall+=day) {
    if (!matches(slot,wall,target)) continue
    for (const offset of offsets) {
      const at=wall-offset
      if (local(at)!==wall) continue
      if (at>=due) return at
      break
    }
  }
  return Infinity
}

export function catchUpSkip(doc:SettingsDocument,row:Receipt,records:Iterable<Receipt>,now:number):DeliveryState['skipReason'] {
  if (!isCatchUp(row)) return
  const due=Date.parse(row.scheduledAt)
  const own=doc.slots.findIndex(s=>s.id===row.slotId && s.schedule?.id===row.taskId)
  const latest=new Map<string,number>()
  const manual=new Set<string>()
  for (const receipt of records) {
    if (receipt.unconfirmed) continue
    const at=Date.parse(receipt.scheduledAt)
    if (at<due || at>now) continue
    if (receipt.manual) manual.add(receipt.taskId+'@'+at)
    else latest.set(receipt.taskId,Math.max(latest.get(receipt.taskId) ?? due,at))
  }
  let cutoff=due+limit
  for (const [index,slot] of doc.slots.entries()) {
    const task=slot.schedule
    if (task?.failure==='unreadable') throw new Error(task.problem)
    if (!task?.enabled || task.problem || task.failure) continue
    const floor=task.nextAt ? Date.parse(task.nextAt) : Infinity
    const next=pending(slot,floor,due)
    let last=latest.get(task.id) ?? -Infinity
    // Admission may already have advanced nextAt before the plugin gets
    // the matching inbox. Native run-now also writes lastOccurrence.
    if (task.lastOccurrence && task.nextAt) {
      const at=Date.parse(task.lastOccurrence)
      if (at>=due && at<=now && at>last && !manual.has(task.id+'@'+at)) {
        const local=clock(slot.timeZone)
        if (matches(slot,local(at),local(floor))) last=at
      }
    }
    if (next<=now) last=Math.max(last,next)
    else cutoff=Math.min(cutoff,due+(next-due)/2)
    if (last>due || (last===due && index<own)) return 'newer'
  }
  if (now>=cutoff) return 'expired'
}
