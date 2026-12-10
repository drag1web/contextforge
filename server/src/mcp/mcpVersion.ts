import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
export const mcpVersion: string = require("../../../package.json").version;
