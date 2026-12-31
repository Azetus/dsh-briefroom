import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SettingsDocument } from '../src/settings.ts'
import { registerSettingsHttp } from '../src/host/http.ts'
import { SettingsService } from '../src/host/settings.ts'

function fixture() {
  let value: SettingsDocument = {version:0, global:{}, slots:[]}
  let rejectWrite = false
  const domain = {
    global: {
      get() { return value },
      async set(next: SettingsDocument) {
        if (rejectWrite) throw new Error('storage failure')
        value = next
      },
    },
    async close() {},
  }
  return { settings:new SettingsService(domain), fail:(fail:boolean)=>{rejectWrite=fail}, saved:domain.global.get }
}

test('并发写只接受一次相同版本，失败写入不占用下一版本也不阻塞重试', async () => {
  const {settings, fail, saved} = fixture()
  const first = settings.update({version:0,global:{team:false}})
  const second = settings.update({version:0,global:{language:'繁体中文'}})
  await Promise.all([first, assert.rejects(second, {status:409})])
  assert.deepEqual(saved(), {version:1, global:{team:false},slots:[]})
  fail(true)
  await assert.rejects(settings.update({version:1,global:{}}))
  assert.deepEqual(settings.read(),saved())
  fail(false)
  assert.equal((await settings.update({version:1,global:{}})).version,2)
})

test('Web 设置只接受所有者的同源写入', async () => {
  let handler!: (req: IncomingMessage,res: ServerResponse,peer:{principal:{kind:string}}) => Promise<void>
  const ctx = {
    effect: (use: ()=>void) => use(),
    get: () => undefined,
    webServer:{ register(route:{handler:typeof handler}) { handler = route.handler } },
  } as unknown as Context
  const {settings,saved} = fixture()
  registerSettingsHttp(ctx, settings)
  async function request(kind='owner', site='same-origin') {
    const req = Object.assign(Readable.from([JSON.stringify({version:0,global:{team:false}})]), {
      headers:{'x-briefroom':'1','content-type':'application/json','sec-fetch-site':site},
      method:'POST',url:'/briefroom/settings',
    })
    let status = 0
    const res = {writeHead(code:number) {status = code},end() {}}
    await handler(req as unknown as IncomingMessage,res as unknown as ServerResponse,{principal:{kind}})
    return status
  }
  assert.equal(await request('guest'),403)
  assert.equal(await request('owner','cross-site'),403)
  assert.equal(saved().version,0)
  assert.equal(await request(),200)
  assert.deepEqual(saved().global,{team:false})
})
