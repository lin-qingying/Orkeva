import { z } from 'zod';
import { GraphStatusSchema } from './graph.js';

export const TaskSummarySchema = z.object({
  id: z.string(),
  projectId: z.string().nullable(),
  title: z.string(),
  status: GraphStatusSchema,
  pinned: z.boolean().default(false),
  archived: z.boolean().default(false),
  nodeCount: z.number().int().nonnegative().default(0),
  hasGraph: z.boolean().default(false),
  model: z.string().default(''),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type TaskSummary = z.infer<typeof TaskSummarySchema>;
