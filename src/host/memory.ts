import type { Context } from '@deepseek-ai/cordis'
import { registerDataHttp } from './http.ts'
import { type LibraryService,memoryActionSchema } from './library.ts'
import type { Newsroom } from './newsroom.ts'
import { receipt } from './receipt.ts'
import { memoryFields } from './interest-fields.ts'
import { registerUserTool,reviewData } from './user-tool.ts'

export function registerMemory(ctx:Context,library:LibraryService,room:Newsroom){
  ctx.inject(['webServer'],scope=>registerDataHttp(scope,'library',()=>library.snapshot(),input=>library.action(input)))
  registerUserTool(ctx,room,{
    name:'briefroom_memory',schema:memoryActionSchema,
    description:'Manage Briefroom personalization. Start with get for current settings and evidence. Distinguish unconfirmed observations, short and long interests from eligibility. Origin manual denotes a reader-written question, not human review. Do not promise expiry dates. Only on explicit request use update for enabled or followSaved, exclude to reduce recommendations, restore to undo exclusion, correct to revise an interest, forget to remove it, clear to erase inferences and unbind the memory session, or replaceSession to use a fresh DSH conversation for the next automatic review. Keep the current conversation, stored interests and any running review when replacing. Writes require the latest version and the current reader instruction as quote. For explicit tracking use briefroom_follow. For editorial preferences use briefroom_settings.',
    confirm:args=>args.action==='clear' || args.enabled===true || args.followSaved===true,
    review:args=>reviewData(ctx,'memory',args),
    render(args,result:{version:number}){
      if(args.action!=='get'){
        const outcome:Record<string,string>={
          update:'Personalization switches saved.',exclude:'Exclusion saved.',restore:'Exclusion removed.',
          correct:'Interest corrected.',forget:'Interest forgotten.',clear:'Learning cleared and memory session unbound.',
          replaceSession:'A new memory session will be used on the next automatic review. Any active review continues.',
        }
        return outcome[String(args.action)]+' Library version '+result.version+'.'
      }
      return receipt(result,{
        ...memoryFields,
        version:'Library version for writes',enabled:'Personalization enabled',
        followSaved:'Consider recent bookmarks when enabled',excluded:'Excluded topics',notice:'Visibility while disabled',
        reviewer:'Automatic review session',status:'Review status (waiting, running, idle, failed or stopped)',
        sessionId:'DSH memory session ID',replaceNext:'Use a new session on next automatic review',
        'reviewer.lastReviewedAt':'Last automatic report saved (Unix ms)',
        interests:'Visible observations and interests',eligible:'May inform suggestions',corrected:'Reader correction',
        summary:'Earlier supporting angle',reasons:'Up to four recent signals, newest first',storyId:'Published story ID',
        exchangeId:'Question exchange ID',observation:'Question angle',title:'Story title excerpt',
        against:'Counterevidence',resolved:'Counterevidence no longer pauses suggestions',
      })
    },
    async apply(args,signal,verify){
      const result=await library.memory(args,signal,verify)
      if(args.action!=='get') return {version:result.version}
      return {...result,
        ...(!result.enabled && {notice:'Interests are hidden while personalization is off. Disabling does not clear records. Stored records still age normally.'}),
        interests:result.interests.map(({expiresAt:_,...item})=>item)}
    },
  })
}
