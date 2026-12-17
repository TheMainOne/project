import { t } from "./i18n.js";

let last="";
export function showAttention(preview) {
  const link=document.getElementById("proactive-link"),box=document.getElementById("attention");
  const signature=JSON.stringify(preview || null);
  if (signature===last) return;
  last=signature;
  link.hidden=!preview;
  const first=preview?.first;
  box.hidden=!first && !preview?.unavailable;
  if (!preview) return;
  link.textContent=t("Помощник","Assistant")+(preview.active ? " · "+preview.active : "");
  link.title="Proactive Assistant";
  if (box.hidden) return;
  const title=document.createElement("strong"),summary=document.createElement("span"),action=document.createElement("a");
  box.dataset.urgent=String(first?.priority==="high");
  title.textContent=preview.urgent ? t("Срочно · ","Urgent · ")+preview.urgent : "JARVIS";
  summary.textContent=first ? [first.number && "ECN "+first.number,first.title,first.reason].filter(Boolean).join(" · ") :
    t("Не удалось обновить список уведомлений.","Could not refresh assistant alerts.");
  summary.title=summary.textContent;
  action.textContent=first ? t("Проверить →","Review →") : t("К уведомлениям →","Open alerts →");
  action.href="/jarvis/proactive"+(first ? "?id="+encodeURIComponent(first.id) : "");
  box.replaceChildren(title,summary,action);
}
