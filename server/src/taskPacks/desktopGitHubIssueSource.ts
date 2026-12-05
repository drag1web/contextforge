import { z } from "zod";
import { isSecretLikeSemanticLiteral } from "../contextEngineV2/domain/semanticLiteralSafety.js";

export const containsSensitiveTaskText = (text: string) => isSecretLikeSemanticLiteral(text) ||
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|[a-z][a-z0-9+.-]*:\/\/[^/\s]+:[^@\s]+@/iu.test(text);

const safe = (value: string) => !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|\p{Cf}/u.test(value) && !containsSensitiveTaskText(value);
export const desktopGitHubIssueSource = z.object({
  owner: z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}$/iu),
  repo: z.string().regex(/^[a-z0-9_.-]{1,100}$/iu).refine(value => value !== "." && value !== ".."),
  number: z.number().int().positive().safe(),
}).strict();

export const desktopGitHubIssueDraft = z.object({
  source: desktopGitHubIssueSource,
  title: z.string().min(1).max(500).refine(value => safe(value) && !/[\r\n\t]/u.test(value)),
  body: z.string().max(4000).refine(safe).nullable(),
  bodyStatus: z.enum(["complete", "limited", "unavailable"]),
}).strict();
