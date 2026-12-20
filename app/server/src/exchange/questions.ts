import { z } from 'zod'
export const questionsSchema = z
  .array(
    z
      .object({
        field: z.string().max(64),
        required: z.boolean().default(false),
        help: z.string().max(500).default(''),
        when: z
          .object({
            field: z.string().max(64),
            equals: z.union([z.string().max(500), z.number().finite(), z.boolean()]),
          })
          .optional(),
      })
      .strict(),
  )
  .max(100)
export type Question = z.infer<typeof questionsSchema>[number]
// Only earlier questions may control later questions, so the evaluation is acyclic.
export function activeQuestions(questions: Question[], data: Record<string, unknown>) {
  const active = new Set<string>()
  for (const q of questions)
    if (
      !q.when ||
      (active.has(q.when.field) &&
        (Array.isArray(data[q.when.field])
          ? (data[q.when.field] as unknown[]).includes(q.when.equals)
          : data[q.when.field] === q.when.equals))
    )
      active.add(q.field)
  return active
}
export function questionProblem(questions: Question[], fields: any[]) {
  const seen = new Set<string>()
  for (const q of questions) {
    const f = fields.find((f) => f.key === q.field)
    if (!f || seen.has(q.field)) return 'Each selected field must occur exactly once'
    if (q.when) {
      if (f.required) return 'A table-required field cannot be conditional'
      const parent = fields.find((f) => f.key === q.when!.field)
      if (!seen.has(q.when.field) || !parent) return 'Conditions must refer to an earlier question'
      const value = q.when.equals
      if (
        parent.kind === 'boolean'
          ? typeof value !== 'boolean'
          : ['number', 'money'].includes(parent.kind)
            ? typeof value !== 'number'
            : typeof value !== 'string'
      )
        return 'Condition value has the wrong type'
      if (parent.kind === 'select' && !parent.options?.includes(value))
        return 'Choose an available option for the condition'
    }
    seen.add(q.field)
  }
  if (seen.size !== fields.length) return 'Include every selected field in the question order'
  return null
}
