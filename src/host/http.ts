import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { localeId } from './locale.ts'
import { z } from 'zod'
import type { Newsroom } from './newsroom.ts'
import { questionMemoryFields } from './storage.ts'
import { SettingsError, settingsCatalog, type SettingsService } from './settings.ts'

export const commandSchema = z.discriminatedUnion('action', [
  z.strictObject({action:z.literal('generate'), id:z.uuid(), selection:z.strictObject({
    version:z.number().int().nonnegative(),slotId:z.string().min(1).max(128).optional(),
  }).optional()}),
  z.strictObject({action:z.literal('retry'), id:z.uuid()}),
  z.strictObject({action:z.literal('ask'), id:z.uuid(), input:z.strictObject({
    ...questionMemoryFields,
    issueId:z.string().min(1).max(80), question:z.string().trim().min(1).max(4000),
    storyIds:z.array(z.string().min(1).max(100)).max(12),
    focusId:z.string().min(1).max(100).optional(),
    after:z.number().int().min(0).max(1000),
  })}),
  z.strictObject({action:z.literal('cancel'), id:z.uuid()}),
  z.strictObject({action:z.literal('read'), id:z.uuid()}),
])

interface Route {
  kind: 'exact'
  auth: 'required'
  path: string
  handler(req: IncomingMessage, res: ServerResponse, peer?: {principal:{kind:string}}): Promise<void>
}

async function parseJson(req: IncomingMessage, limit: number): Promise<unknown> {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return
  let body = ''
  req.setEncoding('utf8')
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    body += chunk
    if (body.length > limit) { req.resume(); return }
  }
  try { return JSON.parse(body) } catch { return }
}

type Reply = (code: number, data?: unknown) => void

// Both routes are served by the existing owner-only Web host.
function registerRoute(ctx: Context, path: string, handle:
  (req: IncomingMessage, res: ServerResponse, reply: Reply) => Promise<void>) {
  const server = (ctx as Context & {webServer:{register(route: Route): () => void}}).webServer
  const route: Route = {
    kind:'exact', auth:'required', path,
    async handler(req, res, peer) {
      const reply = (code:number, data?:unknown) => {
        if (res.destroyed || res.writableEnded) return
        res.writeHead(code, {'content-type':'application/json; charset=utf-8', 'cache-control':'no-store'})
        res.end(data === undefined ? undefined : JSON.stringify(data))
      }
      if (peer?.principal.kind !== 'owner' || req.headers['x-briefroom'] !== '1' ||
        (req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site']))) {
        return reply(403,{error:'请在本机 DSH 的所有者窗口打开简报室。'})
      }
      if (req.method !== 'GET' && req.method !== 'POST') return reply(405)
      await handle(req, res, reply)
    },
  }
  ctx.effect(() => server.register(route))
}

export function registerDataHttp(ctx:Context,path:string,read:()=>unknown,
  write:(input:unknown)=>Promise<unknown>,version?:()=>number) {
  registerRoute(ctx,'/briefroom/'+path,async(req,_res,reply)=>{
    if (req.method==='GET' && version && since(req)===String(version())) return reply(204)
    try {
      if (req.method==='GET') return reply(200,read())
      const data=await parseJson(req,512000)
      if (!data || typeof data!=='object') return reply(400,{error:'请检查请求内容。'})
      reply(200,await write(data))
    } catch (e) {
      if (e instanceof Error && 'status' in e && (e.status===400 || e.status===409)) return reply(e.status,{error:e.message})
      reply(503,{error:'暂时无法保存，请重新连接后核对。'})
    }
  })
}

function since(req: IncomingMessage) {
  return new URL(req.url ?? '/', 'http://localhost').searchParams.get('since')
}

export function registerHttp(ctx: Context, room: Newsroom) {
  registerRoute(ctx, '/briefroom/api', async (req, res, reply) => {
    try {
      if (req.method === 'POST') {
        const command = commandSchema.safeParse(await parseJson(req, 32000)).data
        if (!command) return reply(400,{error:'请检查提问内容和选择的报道。'})
        if (command.action === 'ask') await room.ask(command.input,command.id)
        else if (command.action === 'read') await room.markRead(command.id)
        else if (command.action === 'cancel') await room.cancel(command.id)
        else if (command.action === 'retry') await room.retry(command.id)
        else await room.generate(command.id,undefined,undefined,command.selection?.slotId,command.selection?.version,
          {locale:localeId(req.headers['x-briefroom-locale'])})
      } else if (since(req) === room.version) {
        await new Promise<void>(resolve => {
          const finish = () => {
            clearTimeout(timer)
            off()
            res.off('close',finish)
            resolve()
          }
          const timer = setTimeout(finish,15000)
          const off = room.subscribe(finish)
          res.once('close',finish)
        })
        if (since(req) === room.version) return reply(204)
      }
      reply(200, {version:room.version, snapshot:room.snapshot()})
    } catch (error) {
      reply(409,{error:error instanceof Error ? error.message : '操作失败，请重新连接简报室。'})
    }
  })
}

export function registerSettingsHttp(ctx: Context, settings?: SettingsService) {
  registerRoute(ctx, '/briefroom/settings', async (req, _res, reply) => {
    if (!settings) return reply(503, {error:'无法打开设置存储。请检查 DSH 的存储状态后重新加载插件。'})
    try {
      const save=async()=>{
        const input=await parseJson(req,512000)
        return input && typeof input==='object' && 'action' in input ? settings.manage(input) : settings.update(input)
      }
      const document = req.method==='POST' ? await save() : await settings.sync()
      if (req.method==='GET' && since(req)===String(document.version) && !document.slots.some(s=>s.schedule)) return reply(204)
      const catalog = await settingsCatalog(ctx)
      reply(200, { document,catalog,scheduleAvailable:settings.available,deliveries:settings.deliveries() })
    } catch (error) {
      if (error instanceof SettingsError) return reply(error.status, {error:error.message})
      reply(503, {error:'设置存储暂不可用，请重新连接并核对保存状态。'})
    }
  })
}
