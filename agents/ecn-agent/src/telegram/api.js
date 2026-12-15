import { t } from "../i18n.js";
// All Telegram traffic uses the official HTTPS endpoint. Provider errors can contain the bot URL.
export const telegramErrorMessage = status => status ? "Telegram API · HTTP " + status : t("Ответ Telegram не получен.","Telegram did not respond.");

export class TelegramError extends Error {
  constructor(status, retryAfter = 0) {
    super(telegramErrorMessage(status));
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export function telegramApi(token,fetchImpl = fetch) {
  async function call(method,body,signal,timeout) {
    let response, data;
    try {
      response = await fetchImpl("https://api.telegram.org/bot"+token+"/"+method, {
        method:"POST",redirect:"error",headers:{"Content-Type":"application/json"},
        body:JSON.stringify(body),signal:AbortSignal.any([signal,AbortSignal.timeout(timeout)]),
      });
      data = await response.json();
    } catch (cause) {
      const failure=new TelegramError(response?.ok ? 0 : response?.status || 0);
      failure.beforeConnection=!response && ["ENOTFOUND","EAI_AGAIN","ECONNREFUSED","UND_ERR_CONNECT_TIMEOUT"].includes(cause?.cause?.code);
      throw failure;
    }
    if (!response.ok || data?.ok !== true) {
      const seconds=Number(data?.parameters?.retry_after);
      throw new TelegramError(Number(data?.error_code) || response.status,
        Number.isFinite(seconds) && seconds>0 ? Math.ceil(seconds)*1000 : 0);
    }
    return data.result;
  }
  return {
    async updates(offset,signal) {
      const result=await call("getUpdates",{offset,limit:50,timeout:20,allowed_updates:["message","callback_query"]},signal,30000);
      if (!Array.isArray(result)) throw new TelegramError(0);
      return result;
    },
    async send(chatId,text,keyboard,signal) {
      const result=await call("sendMessage",{chat_id:chatId,text,protect_content:true,
        link_preview_options:{is_disabled:true},...(keyboard.length ? {reply_markup:{inline_keyboard:keyboard}} : {})},signal,15000);
      if (!Number.isSafeInteger(result?.message_id) || String(result.chat?.id)!==chatId || result.message_id<=0) throw new TelegramError(0);
      return result.message_id;
    },
    answer:(id,signal)=>call("answerCallbackQuery",{callback_query_id:id},signal,5000),
  };
}
