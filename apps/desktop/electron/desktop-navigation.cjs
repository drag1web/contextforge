const pages = new Set(["dashboard", "projects", "taskPacks", "reports", "settings"]);
const option = "--contextforge-page";

function isDesktopNavigationArgument(argument) {
  return typeof argument === "string" && (argument === option || argument.startsWith(option + "="));
}

function findDesktopNavigationPage(commandLine) {
  const args = commandLine.filter(isDesktopNavigationArgument);
  if (args.length !== 1) return null;
  const page = args[0].slice(option.length + 1);
  return pages.has(page) ? page : null;
}

module.exports = { findDesktopNavigationPage, isDesktopNavigationArgument };
