import test from 'node:test'
import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import { messageDictionaries, translateMessage } from '../src/messages.ts'
import { supersededEdition } from '../src/shared.ts'
import { reviewData } from '../src/host/user-tool.ts'

const ctx={
  get:(key:string)=>key==='settings'?{describe:()=>[{ns:'locale',value:{preference:'fr-CA'}}]}:undefined,
} as unknown as Context

test('定时任务的等待原因和让位回执使用当前界面语言',()=>{
  for (const [locale,dict] of Object.entries(messageDictionaries)) {
    assert.equal(translateMessage('正在等待当前采编结束。',locale),dict['messages.waitingEdition'])
    assert.equal(translateMessage('当前采编正在等待审批或用户回复。',locale),dict['messages.waitingApproval'])
    assert.equal(translateMessage('正在等待 DSH 确认上一期主编和成员已退出。',locale),dict['messages.waitingTeamExit'])
    assert.equal(translateMessage(supersededEdition,locale),dict['messages.supersededEdition'])
  }
})

test('Host notifications localize complete messages while preserving custom text and dynamic parameters',()=>{
  const title='原文 {name} $& $1「晚报」'
  const range='「'+title+'」继承后的最少条数大于最多条数，请检查篇幅。'
  for (const locale of Object.keys(messageDictionaries)){
    const localized=translateMessage(range,locale)
    assert.ok(localized.includes(title))
    assert.equal(localized===range,locale==='zh')
    assert.equal(translateMessage('未匹配。'+range,locale),'未匹配。'+range)
    assert.equal(translateMessage('已暂停追踪。我有更多要求',locale),'已暂停追踪。我有更多要求')
    assert.equal(translateMessage('开',locale),'开')
    assert.equal(translateMessage('确认修改简报室追踪？',locale),'确认修改简报室追踪？')
  }
  assert.equal(translateMessage('已暂停追踪。','pt-BR'),'Acompanhamento pausado.')
  assert.equal(translateMessage('已暂停追踪。','unknown'),'Tracking paused.')
  assert.equal(translateMessage('已暂停追踪。','zh-Hant'),'已暂停追踪。')
  assert.equal(translateMessage('custom-1 不支持思考强度 medium，请在简报室设置中重新选择。','en-GB'),
    'custom-1 does not support reasoning effort medium. Choose another level in Briefroom settings.')
})

test('memory and tracking approvals provide all UI languages, keep data unchanged and never echo quote',()=>{
  for(const [key,action] of [['memory','update'],['memory','clear'],['follow','stop'],['follow','split']] as const){
    const decision=reviewData(ctx,key,{action,quote:'secret',version:2,...(
      key==='memory' ? {followSaved:true,enabled:false} : {name:'原始事件 $& {name}',storyId:'story-10'})})
    assert.equal(decision.kind,'ask')
    if(decision.kind!=='ask')throw new Error('missing approval')
    const reasons=decision.displayReason!
    assert.equal(decision.reason,reasons.fr)
    assert.deepEqual(Object.keys(reasons).sort(),Object.keys(messageDictionaries).sort())
    for(const message of Object.values(reasons)) {
      assert.doesNotMatch(message,/secret|\bundefined\b/)
      if(key==='follow') {
        assert.ok(message.includes('原始事件 $& {name}'))
        assert.ok(message.includes('story-10'))
      }
    }
    if(key==='memory') assert.match(reasons.en,/Personalization memory Off/)
    if(action==='clear') assert.match(reasons.en,/Clear inferred interests/)
  }
})

test('memory session replacement uses localized approval and missing-session messages',()=>{
  const decision=reviewData(ctx,'memory',{action:'replaceSession',version:9,quote:'private request'})
  if(decision.kind!=='ask')throw new Error('missing approval')
  for(const [locale,dict] of Object.entries(messageDictionaries)){
    const text=decision.displayReason![locale]
    assert.ok(text.includes(dict['messages.approval.replaceSession']))
    assert.ok(text.includes(dict['messages.approval.version']+' 9'))
    assert.doesNotMatch(text,/private request|replaceSession/)
    assert.equal(translateMessage('尚未创建记忆管理会话。',locale),dict['messages.memorySessionMissing'])
  }
})
