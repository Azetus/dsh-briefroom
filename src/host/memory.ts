import type { Context } from '@deepseek-ai/cordis'
import { registerDataHttp } from './http.ts'
import { type LibraryService,memoryActionSchema } from './library.ts'
import type { Newsroom } from './newsroom.ts'
import { registerUserTool,reviewData } from './user-tool.ts'

export function registerMemory(ctx:Context,library:LibraryService,room:Newsroom){
  ctx.inject(['webServer'],scope=>registerDataHttp(scope,'library',()=>library.snapshot(),input=>library.action(input)))
  registerUserTool(ctx,room,{
    name:'briefroom_memory',schema:memoryActionSchema,
    description:'Manage Briefroom personalization. Start with get for current settings and evidence. Only on explicit request use update for enabled or followSaved, exclude to reduce recommendations, restore to undo exclusion, correct to revise an interest, forget to remove it or clear to erase inferences. Writes require the latest version and the current reader instruction as quote. For explicit tracking use briefroom_follow. For editorial preferences use briefroom_settings.',
    confirm:args=>args.action==='clear' || args.enabled===true || args.followSaved===true,
    review:args=>reviewData(ctx,'memory',args),
    apply:(args,signal,verify)=>library.memory(args,signal,verify),
  })
}
