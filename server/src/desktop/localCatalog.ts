import type { Router } from "express";
import { z } from "zod";
import * as catalog from "../rules/rulesService.js";
import { ruleProfilePayloadSchema, ruleItemPayloadSchema, acceptanceCriteriaPayloadSchema } from "../rules/catalogPayloads.js";
import type { SqliteStorageAdapter } from "../storage/SqliteStorageAdapter.js";
import { runSqliteOperation } from "../storage/sqliteOperationQueue.js";

export function registerLocalCatalog(app: Router, db: SqliteStorageAdapter) {
  function collection<S extends z.ZodType, U extends z.ZodType, R>(route: string, kind: string, key: string, schema: S, patch: U,
    create: (input: z.output<S>, store: SqliteStorageAdapter) => Promise<R>,
    update: (id: string, input: z.output<U>, store: SqliteStorageAdapter) => Promise<R>,
    remove: (id: string, store: SqliteStorageAdapter) => Promise<boolean>) {
    const prefix = "/api/catalog/" + route;
    const keySchema = z.string().regex(new RegExp("^custom\\." + kind + "\\.[a-f0-9-]{36}$", "u"));
    app.post(prefix, async (req, res) => {
      const input = schema.parse(req.body);
      const value = await runSqliteOperation(db, async () => {
        const store = await db.readRulesAndTemplatesCatalog();
        if (Object.values(store).some(value => Array.isArray(value) && value.length >= 256)) {
          throw new catalog.RulesServiceError("Catalog entry limit reached.", 409);
        }
        return create(input, db);
      });
      res.json({ ok: true, [key]: value });
    });
    app.put(prefix + "/:id", async (req, res) => {
      const id = keySchema.parse(req.params.id);
      const input = patch.parse(req.body);
      res.json({ ok: true, [key]: await runSqliteOperation(db, () => update(id, input, db)) });
    });
    app.delete(prefix + "/:id", async (req, res) => {
      await runSqliteOperation(db, () => remove(keySchema.parse(req.params.id), db));
      res.json({ ok: true });
    });
  }
  collection("rules", "rule", "ruleItem", ruleItemPayloadSchema.strict(), ruleItemPayloadSchema.partial().strict().refine(input => Object.keys(input).length > 0), catalog.createRuleItem, catalog.updateRuleItem, catalog.deleteRuleItem);
  collection("profiles", "profile", "ruleProfile", ruleProfilePayloadSchema.strict(), ruleProfilePayloadSchema.partial().strict().refine(input => Object.keys(input).length > 0), catalog.createRuleProfile, catalog.updateRuleProfile, catalog.deleteRuleProfile);
  collection("criteria", "criteria", "acceptanceCriteriaPreset", acceptanceCriteriaPayloadSchema.strict(), acceptanceCriteriaPayloadSchema.partial().strict().refine(input => Object.keys(input).length > 0), catalog.createAcceptanceCriteriaPreset, catalog.updateAcceptanceCriteriaPreset, catalog.deleteAcceptanceCriteriaPreset);
}
