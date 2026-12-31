import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { MemorySession } from '../src/host/memory-session.ts'
import { BriefroomSessions } from '../src/host/sessions.ts'

test('重启只撤回本会话的自动归纳，保留用户、重试和第三方消息',()=>{
  const requestId = 'briefroom-review-pending'
  const active = {id:'automatic',source:{kind:'user',rpcId:requestId}}
  const retained = [
    {id:'reader',source:{kind:'user',rpcId:'reader'}},
    {id:'retry',source:{kind:'retry',rpcId:requestId}},
    {id:'foreign',source:{kind:'user',rpcId:requestId,principal:'other'}},
  ]
  const nextTurn = [...retained,active]
  const agent = {status:'idle',inbox:{
    nextTurn,nextStep:[],
    remove(id:string) {
      const index = nextTurn.findIndex(item=>item.id===id)
      if (index>=0) nextTurn.splice(index,1)
      return index>=0
    },
  }}
  const ctx = {agents:new Map([['memory',agent]]),effect(){},on(){}} as unknown as Context
  const session = new MemorySession(ctx,new BriefroomSessions(ctx))
  session.retire('another',requestId)
  assert.equal(nextTurn.length,4)
  session.retire('memory',requestId)
  assert.deepEqual(nextTurn,retained)
})
