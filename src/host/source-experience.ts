import { z } from 'zod'

// These fields may be shown to a future editor. Keep them short and inert.
// Never copy raw tool arguments or page text into a lesson.
export const researchText=(max:number)=>z.string().trim().min(1).max(max).refine(value=>{
  const normalized=value.normalize('NFKC')
  return !/[\p{Cc}\p{Cf}]|https?:\/\/|www\.|<\s*\/?\s*(system|script|assistant|tool)\b|(?:token|api[_-]?key|cookie|signature|authorization|password)\s*[:=]|bearer\s+\S+|\bsk-[\w-]{12,}/iu.test(normalized)
    && !/(?:ignore|override|disregard)\b.{0,36}\b(?:instructions?|prompts?|rules?)\b|(?:忽略|覆盖|无视).{0,12}(?:指令|提示词|规则)|\bbriefroom_\w+|\b(?:web_fetch|web_search|exec_command)\s*\(/iu.test(normalized)
},'Use a concise observation, without URLs, credentials, tool calls or embedded instructions.')

export const technique=z.strictObject({
  when:researchText(160).describe('Situation in which this investigation technique is useful.'),
  approach:researchText(360).describe('How to investigate, including any limits or exceptions.'),
})

export const lesson=z.strictObject({
  action:z.enum(['create','confirm','revise']).describe('Create a lesson, confirm existing wording, or revise it.'),
  observations:z.array(z.string().min(1).max(48).describe('Observation ref returned by review in this attempt.')).min(1).max(8)
    .describe('All observations needed together to support this lesson.'),
  sourceId:z.string().min(1).max(128).optional().describe('Reviewed channel ID for channel insights. Omit for general techniques.'),
  lessonId:z.string().min(1).max(128).optional().describe('Lesson ID from review. Required for confirm and revise, omitted for create.'),
  revision:z.number().int().positive().optional().describe('Current revision from review. Required with lessonId.'),
  technique:technique.optional().describe('For create or revise of a general method. Omit insight.'),
  insight:researchText(260).optional().describe('For create or revise of a channel insight. Omit technique.'),
  reason:researchText(240).optional().describe('Required only for revise. State what changed.'),
  retainEvidence:z.boolean().optional().describe('For revise only. True retains applicable old evidence, omitted or false replaces it.'),
})
export type Lesson=z.infer<typeof lesson>
