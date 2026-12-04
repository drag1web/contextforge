export function isTemplateCompatible(templateTargetTool, targetTool) {
  return templateTargetTool === "generic" || templateTargetTool === targetTool;
}
