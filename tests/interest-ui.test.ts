import assert from 'node:assert/strict'
import test from 'node:test'
import { dictionaries, type Translate } from '../src/client/dictionaries.ts'
import { activityLabel, interestStatus } from '../src/client/interest-text.ts'
import type { Interest } from '../src/library.ts'

test('八种语言分别显示是否可推荐和推断程度，修正不会覆盖排除状态',()=>{
  const item:Interest={topic:'AI',confidence:'较高',corrected:false,eligible:true,reasons:[],expiresAt:1}
  for(const dict of Object.values(dictionaries)){
    const t:Translate=key=>dict[key as keyof typeof dict]
    assert.equal(interestStatus(item,t),dict['settings.eligible']+' · '+dict['settings.strong'])
    const paused={...item,eligible:false,corrected:true}
    assert.equal(interestStatus(paused,t),dict['settings.ineligible']+' · '+dict['settings.corrected'])
    assert.equal(interestStatus({...item,confidence:'较弱'},t),dict['settings.eligible']+' · '+dict['settings.weak'])
    assert.equal(interestStatus({...paused,corrected:false,confidence:'观察中'},t),
      dict['settings.ineligible']+' · '+dict['settings.observing'])
    assert.notEqual(dict['settings.eligible'],dict['settings.ineligible'])
    for(const key of ['memoryPrivacy','memoryPrivacyHint','observation','reasons']) assert.ok(t('settings.'+key).trim())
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
  }
})
