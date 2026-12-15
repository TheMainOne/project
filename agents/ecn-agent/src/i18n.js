import { AsyncLocalStorage } from "node:async_hooks";

const scope = new AsyncLocalStorage();
let preferred = () => "ru";

export function setLanguageSource(source) {
  preferred = source;
}

export function language() {
  return (scope.getStore() ?? preferred()) === "en" ? "en" : "ru";
}

// Pin a request or AI job to one language, even if another tab switches.
export function withLanguage(value, work) {
  if (value !== "en" && value !== "ru") throw new RangeError("Expected en or ru");
  return scope.run(value, work);
}

// Long-lived timers started during a manual sync must see future language changes.
export const usePreferredLanguage = work => scope.exit(work);

export const t = (ru, en) => language() === "en" ? en : ru;
