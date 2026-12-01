const environmentTemplateNames = new Set([
  ".env.example",
  ".env.sample",
  ".env.template",
  ".env.local.example",
  ".env.development.example",
  ".env.production.example",
]);

const managersByLockFile = new Map([
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
]);
const supportedManagers = new Set(managersByLockFile.values());
const pinnedVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;

export function isEnvironmentTemplateName(name: string) {
  return environmentTemplateNames.has(name);
}

export function packageManagerForLockFile(name: string) {
  return managersByLockFile.get(name);
}

export function declaredPackageManager(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 512 || /[\s\p{Cc}\p{Cf}]/u.test(value)) return;
  const separator = value.indexOf("@");
  if (separator <= 0) return;
  const name = value.slice(0, separator);
  if (!supportedManagers.has(name)) return;

  const reference = value.slice(separator + 1);
  const version = pinnedVersion.exec(reference);
  if (version && !version[1]?.split(".").some(part => /^0\d+$/u.test(part))) return name;

  // Classify explicit tool URLs from the declaration alone.
  if (!/^https?:\/\//u.test(reference) || !URL.canParse(reference)) return;
  const url = new URL(reference);
  if (!url.username && !url.password && /\.(?:js|tgz)$/u.test(url.pathname)) return name;
}
