import type { Context } from '@deepseek-ai/cordis'
import { registerDataHttp } from './http.ts'
import { type LibraryService,memoryActionSchema } from './library.ts'
import type { Newsroom } from './newsroom.ts'
import { registerUserTool,reviewData } from './user-tool.ts'

export function registerMemory(ctx:Context,library:LibraryService,room:Newsroom){
  ctx.inject(['webServer'],scope=>registerDataHttp(scope,'library',()=>library.snapshot(),input=>library.action(input)))
  registerUserTool(ctx,room,{
    name:'briefroom_memory',schema:memoryActionSchema,
    description:'Manage Briefroom personalization. Start with get for current settings and evidence. Distinguish unconfirmed observations, short and long interests from eligibility. Origin manual denotes a reader-written question, not human review. Do not promise expiry dates. Only on explicit request use update for enabled or followSaved, exclude to reduce recommendations, restore to undo exclusion, correct to revise an interest, forget to remove it, clear to erase inferences and unbind the memory session, or replaceSession to use a fresh DSH conversation for the next automatic review. Keep the current conversation, stored interests and any running review when replacing. Writes require the latest version and the current reader instruction as quote. For explicit tracking use briefroom_follow. For editorial preferences use briefroom_settings.',
    confirm:args=>args.action==='clear' || args.enabled===true || args.followSaved===true,
    review:args=>reviewData(ctx,'memory',args),
    async apply(args,signal,verify){
      const result=await library.memory(args,signal,verify)
      return {...result,
        ...(!result.enabled && {notice:'Interests are hidden while personalization is off. Disabling does not clear records. Stored records still age normally.'}),
        interests:result.interests.map(({expiresAt:_,...item})=>item)}
    },
  })
}
