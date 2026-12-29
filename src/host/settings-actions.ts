import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { canDetach, resolveSettings } from '../settings.ts'
import type { SettingsCatalog, SettingsDocument, SettingsFields, SettingsSlot } from '../settings.ts'
import { SettingsError, settingsFieldsSchema, settingsSlotSchema } from './settings.ts'
import type { SettingsService } from './settings.ts'

const persona = settingsFieldsSchema.shape.persona.unwrap().omit({customText:true}).partial({text:true})
const fields = settingsFieldsSchema.extend({
  language:settingsFieldsSchema.shape.language.describe('Briefing output language. Use auto to follow DSH, or a language name or code. Do not change it for a reply-only request.'),
  persona:persona.optional().describe('Built-in presets are read-only. Provide only preset for them. For custom, include text exactly as written by the reader, without translation.'),
})
const timing = settingsSlotSchema.pick({name:true,time:true,timeZone:true,days:true}).partial()
const actions = ['list','get','update','create','enable','pause','resume','run','unlink','delete','reset'] as const

// One flat object for DSH's tool registry. The same validator enforces action-
// specific requirements before any read/modify/write operation.
export const settingsActionSchema = z.strictObject({
  action:z.enum(actions).describe('Read with list/get. Create a draft, update selected values or reset them. Enable, pause, resume, run once, unlink or delete a slot only on explicit request.'),
  target:z.string().trim().min(1).max(128).optional()
    .describe('Use global for defaults or a slot ID from list. A unique slot name also works. Omit for create.'),
  version:z.number().int().nonnegative().optional().describe('Writes require the latest version from get or list.'),
  fields:fields.optional().describe('Patch only requested fields. Arrays replace prior values. Read before appending.'),
  slot:timing.optional().describe('Creation requires name and time (HH:mm). Days run from Monday (1) to Sunday (7). Use an IANA timeZone.'),
  reset:z.array(settingsFieldsSchema.keyof().describe('One setting key to stop overriding.')).min(1).optional().describe('For reset only, list the fields to restore to defaults or inherited values.'),
}).superRefine((request,ctx) => {
  const {action,target,version,fields,slot,reset} = request
  const fail = (message:string) => ctx.addIssue({code:'custom',message})
  if (action!=='get' && action!=='list') {
    if (version===undefined) fail('先查询最新版本，再提供 version。')
    if (action!=='create' && !target) fail('请明确全局或时段目标 target。')
  }
  if (action==='create') {
    if (target) fail('新建时段时请在 slot 中提供名称，不填写 target。')
    if (!slot?.name || !slot.time) fail('新建时段需要 slot.name 和 slot.time。')
  } else if (action==='update') {
    if (target==='global' && slot) fail('全局设置不接受时段参数。')
    if (!Object.keys(fields ?? {}).length && !Object.keys(slot ?? {}).length) fail('请选择要更新的设置或时段字段。')
  } else if (fields || slot) fail('只有 create 和 update 可提供 fields 或 slot。')
  if (fields?.persona?.preset==='custom' && fields.persona.text===undefined) fail('自定义风格需要 persona.text。')
  if (fields?.persona && fields.persona.preset!=='custom' && fields.persona.text!==undefined) fail('内置预设只读，请选择自定义风格。')
  if ((action==='reset') !== !!reset) fail('请仅在 reset 时提供非空的 reset 字段列表。')
  if (target==='global' && !['list','get','update','reset'].includes(action)) {
    fail('请选择具体时段。恢复全局默认请使用 reset 并列明字段。')
  }
})

function summary(doc: SettingsDocument, slot: SettingsSlot, available:boolean) {
  const {id,name,time,timeZone,days,schedule} = slot
  const {regions,topics,scope} = resolveSettings(doc.global,slot.overrides)
  const problem=schedule && !available ? '无法读取 DSH 定时任务，显示上次状态。' : schedule?.problem
  return {
    slotId:id,name,time,timeZone,days,regions,topics,scope,
    state:!schedule ? 'draft' : !available ? 'unreadable' : schedule.failure ??
      (schedule.missing ? 'missing' : problem ? 'problem' : schedule.enabled ? 'enabled' : 'paused'),
    // DSH validates lossless JSON, including the absence of undefined keys.
    ...(schedule ? {taskId:schedule.id,lastAt:schedule.lastAt ?? null} : {}),
    ...(problem ? {problem} : {}),
    ...(schedule?.workspaceId && {workspaceId:schedule.workspaceId}),
    ...(schedule?.deliveryError ? {deliveryError:schedule.deliveryError} : {}),
    nextAt:!problem && schedule?.enabled ? schedule.nextAt ?? null : null,
  }
}

type Summary = ReturnType<typeof summary>
interface Result {
  ok:boolean
  status:'ok'|'saved'|'unchanged'|'deleted'|'invalid'|'not_found'|'ambiguous'|'conflict'|'unavailable'|'failed'
  version:number
  message?:string
  target?:string
  catalog?:SettingsCatalog
  slots?:Summary[]
  matches?:Summary[]
  slot?:Summary
  effective?:SettingsFields
  fields?:Partial<SettingsFields>
}

function find(doc:SettingsDocument, target:string) {
  const id = doc.slots.find(s=>s.id===target)
  return id ? [id] : doc.slots.filter(s=>s.name===target)
}

// The settings page keeps inactive drafts. A tool result must never expose
// that text, even on a conflict or via an inherited global preference.
function activeFields<T extends Partial<SettingsFields>>(fields:T):T {
  const {persona}=fields
  if (!persona) return fields
  return {...fields,persona:{preset:persona.preset,text:persona.text}}
}

function readback(doc:SettingsDocument, catalog:SettingsCatalog, available:boolean, slot?:SettingsSlot) {
  return {
    version:doc.version, target:slot?.id ?? 'global', catalog,
    ...(slot ? {slot:summary(doc,slot,available)} : {}),
    fields:activeFields(slot?.overrides ?? doc.global),
    effective:activeFields(resolveSettings(doc.global,slot?.overrides)),
  }
}

function conflict(doc:SettingsDocument, catalog:SettingsCatalog, available:boolean, target?:string):Result {
  const matches = target && target!=='global' ? find(doc,target) : []
  const current = target && (target==='global' || matches.length===1)
    ? readback(doc,catalog,available,matches[0]) : {slots:doc.slots.map(s=>summary(doc,s,available))}
  return {...current,ok:false,status:'conflict',version:doc.version,
    message:'其他位置已更新设置，本次未保存。请核对最新值，涉及同一字段的改动需向读者确认。'}
}

function patch(input: z.infer<typeof fields> = {},prior?:SettingsFields['persona']):Partial<SettingsFields> {
  const {persona,...rest} = input
  if (!persona) return rest
  if (persona.preset==='custom') return {...rest,persona:{preset:'custom',text:persona.text!}}
  const customText=prior?.preset==='custom'?prior.text:prior?.customText
  return {...rest,persona:{preset:persona.preset,text:'',...(customText!==undefined && {customText})}}
}

// C1 supports offline editing. Check an explicit model change against the
// available directory without blocking unrelated edits to a stale selection.
function modelCheck(doc:SettingsDocument, id:string|undefined, catalog:SettingsCatalog) {
  const effective = resolveSettings(doc.global,doc.slots.find(s=>s.id===id)?.overrides)
  const model = effective.model ?? catalog.current
  if (!catalog.models.length || !model) return {warning:'模型目录或宿主默认值不可用，尚未核实模型和档位。'}
  const entry = catalog.models.find(m=>m.provider===model.provider && m.model===model.model)
  if (!entry) return {error:'未在当前目录找到模型，请按 catalog.models 的 provider 和 model 选择。'}
  if (effective.effort && !entry.efforts.includes(effective.effort)) {
    return {error:'所选模型不支持该思考强度，请按目录改用支持的档位或将 effort 设为 null。'}
  }
  return {}
}

export async function settingsAction(
  service:SettingsService, input:unknown, catalog:SettingsCatalog, signal:AbortSignal,
):Promise<Result> {
  signal.throwIfAborted()
  const doc = await service.sync()
  signal.throwIfAborted()
  const {version} = doc
  const parsed = settingsActionSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const message = issue.code==='custom' ? issue.message :
      '请检查参数 '+(issue.path.join('.') || '和允许的字段')+'。本次未保存。'
    return {ok:false,status:'invalid',version,message}
  }
  const {action,target,fields,slot,reset} = parsed.data
  const available=service.available
  const global = target===undefined || target==='global'
  const matches = global ? [] : find(doc,target)
  if (action==='list') return {ok:true,status:'ok',version,
    slots:(global ? doc.slots : matches).map(s=>summary(doc,s,available)),catalog}
  if (action!=='get' && version!==parsed.data.version) return conflict(doc,catalog,available,target)
  if (!global && !matches.length) return {ok:false,status:'not_found',version,
    slots:doc.slots.map(s=>summary(doc,s,available)),message:'未找到此时段，请查询并确认目标。'}
  if (matches.length>1) return {ok:false,status:'ambiguous',version,
    matches:matches.map(s=>summary(doc,s,available)),message:'有重名时段，请向读者核对时间和范围后按 id 操作。'}
  const current = matches[0]
  if (action==='get') return {ok:true,status:'ok',...readback(doc,catalog,available,current)}
  const manage=action==='enable'||action==='pause'||action==='resume'||action==='run'||action==='unlink'||
    (action==='delete' && !!current?.schedule)
  if (!service.available && (manage || (current?.schedule && slot))) {
    return {ok:false,status:'unavailable',...readback(doc,catalog,available,current),
      message:'DSH 定时服务不可用。本次未修改出刊时间、启停状态或任务。'}
  }

  const next = structuredClone(doc)
  let id = current?.id
  if (action==='create') {
    if (doc.slots.length>=20) return {ok:false,status:'invalid',version,message:'时段已达 20 个上限，本次未创建。'}
    id = randomUUID()
    next.slots.push({
      id,name:slot!.name!,time:slot!.time!,days:slot?.days ?? [1,2,3,4,5,6,7],
      timeZone:slot?.timeZone ?? catalog.timeZone,overrides:patch(fields),
    })
  } else if (action==='delete') {
    next.slots = next.slots.filter(s=>s.id!==id)
  } else {
    const edited = next.slots.find(s=>s.id===id)
    if (edited && slot) Object.assign(edited,slot)
    const dest = edited?.overrides ?? next.global
    for (const key of reset ?? []) delete dest[key]
    Object.assign(dest,patch(fields,dest.persona))
  }
  const check = fields && ('model' in fields || 'effort' in fields) ? modelCheck(next,id,catalog) : {}
  if (check.error) return {ok:false,status:'invalid',version,message:check.error,catalog}
  if (!manage && isDeepStrictEqual(doc,next)) {
    return {ok:true,status:'unchanged',...readback(doc,catalog,available,current),...(check.warning ? {message:check.warning} : {})}
  }

  signal.throwIfAborted()
  try {
    const saved = manage ? await service.manage({action,slotId:id,version},signal) : await service.update(next,signal)
    const prior=current?.schedule
    const retained=prior && canDetach(prior) && !prior.missing ? '原生任务 '+prior.id+' 仍在 DSH 中，请单独核对。' : ''
    if (action==='delete') return {ok:true,status:'deleted',version:saved.version,target:id,
      slots:saved.slots.map(s=>summary(saved,s,service.available)),message:prior?.problem ? '已移除本地时段。'+retained : '已删除时段。'}
    const updated = saved.slots.find(s=>s.id===id)
    const message = action==='run' ? '已请求 DSH 立即投递，出刊结果请在简报室查看。'
      : updated && !updated.schedule ? '已保存时段草稿，可按此时段手动生成，不会自动出刊。'+retained
      : updated?.schedule?.problem ?? '设置已保存，从下一次新建采编任务起使用。'
    return {ok:true,status:'saved',...readback(saved,catalog,service.available,updated),message:message+(check.warning ?? '')}
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof SettingsError) {
      if (error.status===409) return conflict(await service.sync(),catalog,service.available,target)
      return {ok:false,status:'invalid',version,message:error.message}
    }
    return {ok:false,status:'failed',version,message:'未能确认保存结果，请先重新查询。'}
  }
}
