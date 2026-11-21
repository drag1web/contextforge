import type { FactId } from "./ids.js";

export const ROUTE_REGISTRATION_SYNTAX = "router_method_literal_path";
export const REGISTERED_CALLBACK_PREDICATE = "registers_callback";
export const NAMED_RUNTIME_EXPORT_PREDICATE = "named_runtime_export";

/** Links into the same parse as the callback identifier source span. */
export interface RegisteredCallbackLinks {
  registrationFactId: FactId;
  bindingFactId: FactId;
}

export interface NamedRuntimeExportLinks {
  definitionFactId: FactId;
  exportFactId: FactId;
}
