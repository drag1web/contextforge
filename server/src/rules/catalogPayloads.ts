import { z } from "zod";
import { catalogLimits } from "../../../packages/shared/src/catalogLimits.mjs";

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
  name: z.string().trim().min(2).max(catalogLimits.name),
  description: z.string().trim().max(catalogLimits.description).optional(),
  taskType: taskTypeSchema,
  enabledRuleIds: z.array(z.string().trim().min(1).max(catalogLimits.referenceLength)).max(catalogLimits.enabledRules).optional(),
  customRules: z.array(z.string().trim().min(1).max(catalogLimits.lineLength)).max(catalogLimits.customRules).optional(),
  acceptanceCriteriaPresetId: z.string().trim().min(1).max(catalogLimits.referenceLength).nullable().optional()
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
  title: z.string().trim().min(2).max(catalogLimits.name),
  description: z.string().trim().max(catalogLimits.description).optional(),
  category: ruleCategorySchema,
  content: z.string().trim().min(10).max(catalogLimits.ruleContent)
});

export const updateRuleItemPayloadSchema = ruleItemPayloadSchema.partial();

export const acceptanceCriteriaPayloadSchema = z.object({
  name: z.string().trim().min(2).max(catalogLimits.name),
  description: z.string().trim().max(catalogLimits.description).optional(),
  taskType: taskTypeSchema,
  criteria: z
    .array(z.string().trim().min(2).max(catalogLimits.lineLength))
    .min(1)
    .max(catalogLimits.criteria)
});

export const updateAcceptanceCriteriaPayloadSchema =
  acceptanceCriteriaPayloadSchema.partial();
