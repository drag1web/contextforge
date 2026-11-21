import { z } from "zod";

const taskTypeSchema = z.enum([
  "general",
  "ui",
  "backend",
  "fullstack",
  "build",
  "bugfix",
  "refactor",
  "docs",
  "tests"
]);

export const ruleProfilePayloadSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).optional(),
  taskType: taskTypeSchema,
  enabledRuleIds: z.array(z.string().trim().min(1).max(180)).max(80).optional(),
  customRules: z.array(z.string().trim().min(1).max(700)).max(20).optional(),
  acceptanceCriteriaPresetId: z.string().trim().min(1).max(180).nullable().optional()
});

export const updateRuleProfilePayloadSchema = ruleProfilePayloadSchema.partial();

const ruleCategorySchema = z.enum([
  "general",
  "ui",
  "backend",
  "bugfix",
  "refactor",
  "docs",
  "tests",
  "assets",
  "verification"
]);

export const ruleItemPayloadSchema = z.object({
  title: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).optional(),
  category: ruleCategorySchema,
  content: z.string().trim().min(10).max(2_000)
});

export const updateRuleItemPayloadSchema = ruleItemPayloadSchema.partial();

export const acceptanceCriteriaPayloadSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).optional(),
  taskType: taskTypeSchema,
  criteria: z
    .array(z.string().trim().min(2).max(700))
    .min(1)
    .max(30)
});

export const updateAcceptanceCriteriaPayloadSchema =
  acceptanceCriteriaPayloadSchema.partial();
