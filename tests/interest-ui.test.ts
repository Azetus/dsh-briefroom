import assert from 'node:assert/strict'
import test from 'node:test'
import { dictionaries, type Translate } from '../src/client/dictionaries.ts'
import { activityLabel, interestStatus, reviewerState } from '../src/client/interest-text.ts'
import type { Interest, ReviewerState } from '../src/library.ts'

test('八语会话状态区分未创建和待处理，只有已绑定的会话能打开或更换',()=>{
  for(const dict of Object.values(dictionaries)){
    const t:Translate=key=>dict[key as keyof typeof dict]
    const view=(reviewer?:ReviewerState,enabled=true)=>reviewerState({reviewer,enabled},t)
    assert.deepEqual(view(),{sessionId:undefined,canReplace:false,status:dict['settings.reviewer.empty']})
    assert.deepEqual(view({status:'idle'}),view())
    assert.equal(view({status:'waiting'}).status,dict['settings.reviewer.waiting'])
    assert.equal(view({status:'failed'}).status,dict['settings.reviewer.failed'])
    const labels=new Set([view().status,view(undefined,false).status])
    for(const status of ['idle','waiting','running','stopped','failed'] as const){
      const shown=view({status,sessionId:'existing'})
      assert.deepEqual(shown,{sessionId:'existing',canReplace:true,status:dict[`settings.reviewer.${status}`]})
      labels.add(shown.status)
    }
    assert.equal(labels.size,7)
    const current={status:'running',sessionId:'existing'} as const
    const paused=view(current,false)
    assert.deepEqual(paused,{sessionId:'existing',canReplace:true,status:dict['settings.reviewer.paused']})
    for(const enabled of [true,false]){
      const replacement=view({...current,replaceNext:true},enabled)
      assert.deepEqual(replacement,{sessionId:'existing',canReplace:false,
        status:view(current,enabled).status+' · '+dict['settings.reviewer.requested']})
    }
    assert.match(dict['settings.reviewer.last'],/\{date\}/)
    for(const key of ['title','hint','open','replace']) assert.ok(t('settings.reviewer.'+key).trim())
    assert.ok(dict['settings.memoryRetention'].includes('DSH'))
  }
})

test('八种语言区分观察、短期和长期兴趣，用户修正不覆盖推荐状态',()=>{
  const item:Interest={topic:'AI',stage:'long',corrected:false,eligible:true,reasons:[],expiresAt:1}
  for(const dict of Object.values(dictionaries)){
    const t:Translate=key=>dict[key as keyof typeof dict]
    const stages=['observation','short','long'] as const
    const labels=stages.map(stage=>dict[`settings.stage.${stage}`])
    assert.equal(new Set(labels).size,3)
    for(const stage of stages) {
      const label=dict[`settings.stage.${stage}`]
      const paused={...item,stage,eligible:false,corrected:true}
      assert.equal(interestStatus(paused,t),[label,dict['settings.ineligible'],dict['settings.corrected']].join(' · '))
      const active=stage!=='observation'
      assert.equal(interestStatus({...item,stage,eligible:active},t),
        [label,dict[active?'settings.eligible':'settings.ineligible']].join(' · '))
    }
    assert.notEqual(dict['settings.eligible'],dict['settings.ineligible'])
    for(const key of ['memoryPrivacy','memoryPrivacyHint','memorySessions','observation','reasons',
      'archivedReasons','noReasons','lastSupported','lastReviewed','counterexample']) assert.ok(t('settings.'+key).trim())
  }
})

test('追问依据区分输入、改写、原样建议，旧记录保持未知',()=>{
  const reason={storyId:'s',title:'模型发布',kind:'question',at:1} as const
  for(const dict of Object.values(dictionaries)){
    const t:Translate=key=>dict[key as keyof typeof dict]
    const labels=(['manual','edited','suggestion','unknown'] as const).map(origin=>activityLabel({...reason,origin},t))
    assert.deepEqual(labels,[dict['settings.question.manual'],dict['settings.question.edited'],
      dict['settings.question.suggestion'],dict['settings.question']])
    assert.equal(new Set(labels).size,4)
    assert.equal(activityLabel(reason,t),dict['settings.question'])
    assert.equal(activityLabel({...reason,kind:'more'},t),dict['settings.more'])
    assert.equal(activityLabel({...reason,kind:'skip'},t),dict['settings.skip'])
    assert.equal(activityLabel({...reason,origin:'manual',against:true},t),
      dict['settings.question.manual']+' · '+dict['settings.counterexample'])
    assert.equal(activityLabel({...reason,kind:'skip',against:true,resolved:true},t),
      dict['settings.skip']+' · '+dict['settings.resolvedCounter'])
    assert.notEqual(dict['settings.resolvedCounter'],dict['settings.counterexample'])
  }
})
