import { language, t } from "./i18n.js";
import { learningPanel } from "./learning-links.js";
export function createReviewPanel({ root, element, date, activeId, addDraft, specialist }) {
  const choices = new Map(), running = new Set(), messages = new Map();
  let reading = null, generation = 0, displayed = null, signature = "";
  async function api(id, input) {
    const response = await fetch("/api/rows/" + encodeURIComponent(id) + "/" + (specialist?.path || "ai-review"), {
      method:input ? "POST" : "GET", cache:"no-store", headers:input ? { "X-ECN-UI":"1","Content-Type":"application/json" } : {},
      body:input ? JSON.stringify(input) : undefined, signal:AbortSignal.timeout(input ? specialist?.timeout || 195000 : 15000),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || t("Ошибка локальной панели.", "Local dashboard error."));
    return data;
  }
  function render(id, state) {
    if (activeId() !== id) return;
    if (!choices.has(id)) choices.set(id,new Set(state.latest?.attachmentIds || []));
    const selected = choices.get(id);
    const allowed = new Set(state.files.filter(f => !f.reason).map(f => f.id));
    for (const fileId of selected) if (!allowed.has(fileId)) selected.delete(fileId);
    const busy = running.has(id) || state.busy, result = state.latest;
    const currentSignature = JSON.stringify([id,state,[...selected],busy,messages.get(id)]);
    if (signature === currentSignature && root.contains(displayed)) return;
    const scroll = root.scrollTop;
    const wrap = element("div",undefined,"ai-review");
    if (Array.isArray(state.learningGuide)) {
      const original=!state.stale && result?.analysis?.draftComment;
      wrap.append(learningPanel(id,state.learningGuide,
        specialist ? ["sap"] : ["comment","notification","closure","approval"],
        ({kind})=>kind==="comment" && original ? {original} : null));
    }
    if (specialist) specialist.header(wrap,state,element);
    else {
      wrap.append(element("p",t("В OpenAI уйдут поля и комментарии этой заявки, подходящие выдержки из справочника и отмеченные файлы.", "OpenAI will receive this request’s fields and comments, relevant knowledge base excerpts and selected files."),"ai-note"));
      if (!state.enabled) wrap.append(element("p",t("Для разбора добавь OPENAI_API_KEY в .env и перезапусти агент.", "Add OPENAI_API_KEY to .env and restart the agent to run an analysis."),"ai-warning"));
      const knowledge = element("details"), version = state.knowledge.version;
      knowledge.append(element("summary",version ? t("База знаний · ", "Knowledge base · ") + version.slice(0,10) : t("База знаний не опубликована", "Knowledge base not published")));
      for (const doc of state.knowledge.documents) knowledge.append(element("p",doc.title + " · " + doc.revision));
      if (!version) knowledge.append(element("p",t("Процедуры можно подключить командой npm run kb:publish.", "Run npm run kb:publish to add procedures.")));
      wrap.append(element("p",t("Модель · ", "Model · ") + state.model, "ai-meta"),knowledge);
    }
    const files = element("fieldset");
    files.append(element("legend",t("Вложения для разбора", "Attachments to analyze")));
    if (!state.files.length) files.append(element("p",t("В снимке этой заявки вложений нет.", "This snapshot has no attachments."),"ai-note"));
    for (const f of state.files) {
      const label = element("label",undefined,"ai-file"), check = element("input");
      check.type = "checkbox"; check.checked = selected.has(f.id);
      check.disabled = busy || Boolean(f.reason) || !state.smartsheetConfigured || (!check.checked && selected.size >= state.limits.count);
      check.addEventListener("change",() => {
        if (check.checked) selected.add(f.id); else selected.delete(f.id);
        messages.delete(id); render(id,state);
      });
      label.append(check,element("span", f.name + (f.reason ? " · " + f.reason : f.sizeInKb != null ? " · " + f.sizeInKb + t(" КБ", " KB") : "")));
      files.append(label);
    }
    if (state.files.length) files.append(element("p",t("До 5 файлов. До 12 МиБ каждый и до 20 МиБ суммарно.", "Up to 5 files, 12 MiB per file and 20 MiB total."),"ai-note"));
    wrap.append(files);
    const run = element("button",busy ? t("Выполняется разбор…", "Analyzing…") : specialist?.button || t("Разобрать ECN", "Analyze ECN"),"button primary");
    run.type = "button"; run.disabled = busy || (!state.enabled && !(specialist && !state.knowledgeVersion));
    run.addEventListener("click",async () => {
      if (activeId() !== id || running.has(id)) return;
      running.add(id); messages.delete(id); generation++; render(id,state);
      try {
        const next = await api(id,{basis:state.basis,attachmentIds:[...selected]});
        messages.set(id,specialist ? "" : next.reused ? t("Открыт сохранённый разбор этих данных.", "Loaded the saved analysis for this request.") : t("Разбор сохранён.", "Analysis saved."));
        state = next;
      } catch (e) { messages.set(id,e.message); }
      finally { generation++;running.delete(id); if (activeId() === id) { render(id,state); void refresh(); } }
    });
    wrap.append(run);
    if (messages.get(id)) {
      const feedback = element("p",messages.get(id),"ai-feedback");
      feedback.setAttribute("role","status"); wrap.append(feedback);
    }
    // Records from before the language switch was introduced are in Russian.
    if (result && (result.language || "ru") !== language && (!specialist || result.plan)) {
      wrap.append(element("p",t(
        "Сохранённый результат на английском. Запусти разбор ещё раз, чтобы получить результат на русском.",
        "This saved result is in Russian. Run the analysis again for an English version."
      ),"ai-note"));
    }
    if (result && specialist) {
      specialist.result(wrap,state,selected,element,id);
    } else if (result) {
      wrap.append(element("h3",t("Последний разбор", "Latest analysis")),element("p",date(result.createdAt) + " · " + result.model + t(" · база ", " · knowledge base ") + (result.knowledgeVersion.slice(0,10) || t("не подключена", "not connected")),"ai-meta"));
      if (state.stale) wrap.append(element("p",t("Разбор устарел. Изменились данные, модель или версия базы знаний.", "Analysis outdated. The data, model or knowledge base version changed."),"ai-warning"));
      const sameFiles = JSON.stringify([...selected].sort()) === JSON.stringify([...result.attachmentIds].sort());
      if (!sameFiles) wrap.append(element("p",t("Выбран другой набор вложений. Нажми «Разобрать ECN» для этого набора.", "The attachment selection changed. Select “Analyze ECN” to review these files."),"ai-warning"));
      const citedFiles = result.sources.filter(s => s.kind === "file");
      wrap.append(element("p",t("Файлы в этом разборе: ", "Files in this analysis · ") + (citedFiles.map(s => s.label).join(", ") || t("без файлов", "no files")),"ai-meta"));
      for (const note of result.coverage) wrap.append(element("p",note,"ai-note"));
      const refs = new Map(result.sources.map(s => [s.id,s]));
      function addFinding(group, finding) {
        const block = element("div",undefined,"ai-finding");
        block.append(element("p",finding.text));
        for (const key of finding.sources) {
          const source = refs.get(key);
          if (!source) continue;
          const node = element("details");
          node.append(element("summary",source.label || source.id),element("p",source.text,"ai-quote"));
          if (source.kind === "file" && !state.stale) {
            const link = element("a",t("Открыть исходное вложение", "Open original attachment"));
            link.href = "/api/rows/" + encodeURIComponent(id) + "/attachments/" + encodeURIComponent(source.id.slice(5)) + "/open";
            link.target = "_blank"; link.rel = "noopener noreferrer"; node.append(link);
          }
          block.append(node);
        }
        group.append(block);
      }
      addFinding(wrap,result.analysis.summary);
      for (const [key,title] of Object.entries({ changes:t("Что меняется", "What changes"),approvers:t("Предлагаемые согласующие", "Suggested approvers"),questions:t("Что уточнить", "Questions to clarify"),nextSteps:t("Следующие действия", "Next steps") })) {
        if (!result.analysis[key].length) continue;
        wrap.append(element("h4",title));
        for (const finding of result.analysis[key]) addFinding(wrap,finding);
      }
      if (result.analysis.draftComment) {
        wrap.append(element("h4",t("Черновик комментария", "Comment draft")),element("p",result.analysis.draftComment,"ai-quote"));
        const insert = element("button",t("Добавить в черновик", "Add to draft"),"button");
        insert.type = "button"; insert.disabled = busy || state.stale || !sameFiles;
        insert.addEventListener("click",async () => {
          insert.disabled = true;
          try {
            const now = await api(id);
            if (activeId() !== id) return;
            if (now.stale || now.busy || !now.latest || now.latest.id !== result.id || now.latest.createdAt !== result.createdAt ||
                JSON.stringify([...choices.get(id)].sort()) !== JSON.stringify([...result.attachmentIds].sort()))
              throw new Error(t("Данные или выбор вложений изменились. Проверь актуальный разбор.", "The data or attachment selection changed. Check the latest analysis."));
            addDraft(id,result.analysis.draftComment);
          } catch (e) { messages.set(id,e.message); if (activeId() === id) void refresh(); }
          finally { insert.disabled = false; }
        });
        wrap.append(insert);
      }
    }
    root.replaceChildren(wrap); root.scrollTop = scroll; displayed = wrap; signature = currentSignature;
  }
  async function refresh() {
    const id = activeId();
    if (!id || (running.has(id) && !specialist) || reading === id) return;
    const ticket = ++generation; reading = id;
    try { const state = await api(id); if (generation === ticket && activeId() === id) render(id,state); }
    catch (e) { if (generation === ticket && activeId() === id) root.replaceChildren(element("p",e.message,"ai-warning")); }
    finally { if (reading === id) reading = null; }
  }
  return { refresh };
}
