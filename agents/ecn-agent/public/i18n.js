export const language = globalThis.document?.documentElement?.lang === "en" ? "en" : "ru";
export const locale = language === "en" ? "en-US" : "ru-RU";
export const t = (ru, en) => language === "en" ? en : ru;
export const manualMode = {
  label: t("Ручной режим", "Manual mode"),
  hours: t("Автоматические проверки · Пн–Пт, 08:00–18:00 по Нью-Йорку", "Automatic checks · Mon–Fri, 08:00–18:00 New York time"),
  sync: t("Обновить из Smartsheet", "Refresh from Smartsheet"),
  hint: t("Обновление загрузит строки, комментарии и файлы без автонумерации, фонового анализа и рассылок.",
    "Refresh loads rows, comments and files without numbering, background analysis or reminders."),
};
export const calendarDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) ?
  new Date(value+"T00:00:00Z").toLocaleDateString(locale,{timeZone:"UTC",year:"numeric",month:"2-digit",day:"2-digit"}) : value;

const control = globalThis.document?.getElementById("language-switch");
export let switchingLanguage = false;
if (control) {
  // A field can have a recommendation or a saved draft assigned by script.
  // Only warn about edits made in this tab and still on the page.
  const edits = new WeakSet();
  const editable = "textarea, input:not([type=search]), form select, #editor select, .task select";
  function rememberEdit(event) {
    if (event.isTrusted && event.target.matches?.(editable)) edits.add(event.target);
  }
  document.addEventListener("input",rememberEdit,true);
  document.addEventListener("change",rememberEdit,true);
  control.setAttribute("aria-label", t("Язык агента", "Agent language"));
  for (const button of control.querySelectorAll("button")) {
    const value = button.lang;
    button.setAttribute("aria-pressed", String(value === language));
    button.addEventListener("click", async () => {
      if (value === language || control.hasAttribute("aria-busy")) return;
      const dirty = [...document.querySelectorAll(editable)].some(field=>{
        if (field.hasAttribute("data-immediate")) return false;
        if (field.hasAttribute("data-draft")) return Boolean(field.value.trim());
        return edits.has(field);
      });
      if (dirty && !confirm(t("Страница перезагрузится. Несохранённые правки могут пропасть. Переключить язык?",
        "Switching languages reloads the page. Unsaved edits may be lost. Continue?"))) return;
      control.setAttribute("aria-busy", "true");
      try {
        const response = await fetch("/api/language", {method:"POST",
          headers:{"Content-Type":"application/json","X-ECN-UI":"1"},body:JSON.stringify({language:value})});
        if (!response.ok || (await response.json()).language !== value) throw new Error();
        switchingLanguage = true;
        location.reload();
      } catch {
        alert(t("Не удалось сохранить язык. Проверь подключение и повтори попытку.",
          "Could not save the language. Check the connection and try again."));
      } finally {
        control.removeAttribute("aria-busy");
      }
    });
  }
}
