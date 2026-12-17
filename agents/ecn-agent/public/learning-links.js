import {t} from "./i18n.js";

export const categories={
  approval:t("Согласующие","Approvers"),
  sap:t("Инструкции SAP","SAP instructions"),
  notification:t("Уведомление клиента","Customer notification"),
  comment:t("Текст комментария","Comment wording"),
  closure:t("Закрытие ECN","ECN closure"),
};

// A correction can contain internal text. Pass it directly to the new tab
// without putting the draft in a URL, browser history or persistent storage.
function offerSeed(link,rowId,kind,seed) {
  link.addEventListener("click",()=>{
    if (typeof BroadcastChannel!=="function") return;
    const draft=seed({kind});
    if (!draft?.original && !draft?.text && !draft?.departments?.length) return;
    const id=crypto.randomUUID();
    const channel=new BroadcastChannel("ecn-learning-"+id);
    const url=new URL(link.href);
    url.searchParams.set("handoff",id);
    link.href=url.href;
    setTimeout(()=>{url.searchParams.delete("handoff");link.href=url.href;},0);
    const timer=setTimeout(()=>channel.close(),20000);
    channel.onmessage=({data})=>{
      if (data?.rowId!==rowId || data?.kind!==kind) return;
      channel.postMessage({original:draft.original,text:draft.text,departments:draft.departments});
      clearTimeout(timer);
      channel.close();
    };
  });
}

export function receiveSeed(id,rowId,kind) {
  if (!/^[a-f0-9-]{36}$/.test(id || "") || typeof BroadcastChannel!=="function") return null;
  return new Promise(resolve=>{
    const channel=new BroadcastChannel("ecn-learning-"+id);
    function done(value) {channel.close();resolve(value);}
    const timer=setTimeout(()=>done(null),1800);
    channel.onmessage=({data})=>{clearTimeout(timer);done(data);};
    channel.postMessage({rowId,kind});
  });
}

export function correctionLink(rowId,kind,title,seed) {
  const link=document.createElement("a");
  link.href="/jarvis/learning?"+new URLSearchParams({rowId,category:kind});
  link.target="_blank";
  link.rel="noopener noreferrer";
  link.textContent=title+" ↗";
  if (seed) offerSeed(link,String(rowId),kind,seed);
  return link;
}

export function learningPanel(rowId,guidance,kinds=Object.keys(categories),seed) {
  const relevant=guidance.filter(item=>kinds.includes(item.kind));
  const box=document.createElement("details"), heading=document.createElement("summary");
  box.className="approval-memory";
  box.open=relevant.length>0;
  heading.textContent=relevant.length ?
    t("Проверенные рекомендации","Reviewed guidance")+" · "+relevant.length :
    t("Добавить поправку для обучения","Teach JARVIS a correction");
  box.append(heading);
  for (const item of relevant) {
    const title=document.createElement("strong"), advice=document.createElement("p");
    title.textContent=[categories[item.kind],item.semantic?.label,"v"+item.version].filter(Boolean).join(" · ");
    advice.textContent=item.text;
    box.append(title,advice);
    if (item.semantic) {
      const evidence=document.createElement("small");
      evidence.textContent=t("Примеры ECN · ","ECN examples · ")+item.sources.slice(0,5).map(s=>s.number).join(", ");
      box.append(evidence);
    }
  }
  if (relevant.length) {
    const note=document.createElement("small");
    note.textContent=t("Рекомендации требуют проверки и не меняют ECN автоматически.",
      "Review these suggestions before use. They do not change the ECN automatically.");
    box.append(note);
  }
  const links=document.createElement("p");
  for (const kind of kinds) {
    if (links.childNodes.length) links.append(" · ");
    links.append(correctionLink(rowId,kind,categories[kind],seed));
  }
  box.append(links);
  return box;
}
