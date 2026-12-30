import { localDay } from "../approval-monitor/clock.js";

const weekdays = [
  "sunday воскресенье воскресенью воскресенья", "monday понедельник понедельнику понедельника",
  "tuesday вторник вторнику вторника", "wednesday среда среду среде среды",
  "thursday четверг четвергу четверга", "friday пятница пятницу пятнице пятницы",
  "saturday суббота субботу субботе субботы",
].map(line=>line.split(" "));
const months = [
  "jan january января", "feb february февраля", "mar march марта", "apr april апреля", "may мая", "jun june июня",
  "jul july июля", "aug august августа", "sep sept september сентября", "oct october октября",
  "nov november ноября", "dec december декабря",
].map(line=>line.split(" "));
const offset=(day,days)=>new Date(Date.parse(day)+days*86400000).toISOString().slice(0,10);

// Month/day is the site's slash convention. Dotted dates are day.month.
// An omitted year must not silently turn a missed deadline into a year-long hold.
function calendarDay(base,year,month,day) {
  const inferred=Number(base.slice(0,4))+(base.slice(5,7)==="12" && Number(month)===1 ? 1 : 0);
  const yyyy=year ? year.padStart(4,"20") : inferred;
  return localDay([yyyy,String(month).padStart(2,"0"),day.padStart(2,"0")].join("-"));
}

function resolveDay(value,base) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return localDay(value);
  const numeric=/^(\d{1,2})([./])(\d{1,2})(?:\2(\d{2}|20\d{2}))?$/.exec(value);
  if (numeric) {
    const [,a,sep,b,year]=numeric;
    return sep==="/" ? calendarDay(base,year,a,b) : calendarDay(base,year,b,a);
  }
  const named=/^(?:([a-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?|(\d{1,2}) ([a-zа-я]+))(?:,? (20\d{2}))?$/u.exec(value);
  if (named) {
    const month=months.findIndex(names=>names.includes(named[1] || named[4]))+1;
    return month ? calendarDay(base,named[5],month,named[2] || named[3]) : null;
  }
  if (value==="today" || value==="сегодня" || value==="eod") return base;
  if (value==="tomorrow" || value==="завтра") return offset(base,1);
  if (value==="послезавтра") return offset(base,2);
  const weekday=/^(?:(this|next|эт(?:от|у|о|ой)|следующ(?:ий|ую|ее|ей|ему|его)) )?([a-zа-я]+)$/u.exec(value);
  if (!weekday) return null;
  const target=weekdays.findIndex(names=>names.includes(weekday[2]));
  if (target<0) return null;
  const start=new Date(base).getUTCDay();
  // "Next Friday" is ambiguous. Use the later interpretation (next calendar week).
  if (weekday[1]) {
    const next=weekday[1]==="next" || weekday[1].startsWith("следующ");
    return offset(base,(target+6)%7-(start+6)%7+(next?7:0));
  }
  return offset(base,(target-start+7)%7);
}

const future=/\b(?:(?:i|we)(?:'ll| will)|i(?:'m| am) going to|we(?:'re| are) going to|(?:this|that|it) will be)\b|(?:^|\s)(?:сделаю|сделаем|завершу|завершим|закончу|закончим|обновлю|обновим|проверю|проверим|отправлю|отправим|пришлю|пришлем|предоставлю|предоставим|подтвержу|подтвердим|отвечу|ответим|будет готов[аоы]?)(?=\s|[.!?,]|$)/u;
const task=/^ (?:complete|finish|send|provide|review|check|reply|confirm|respond|update|share|submit|deliver|upload|prepare|post|revise|release|approve|return|create|notify|handle|do (?:this|it|that)|have (?:this|it|that) (?:ready|done|completed)|follow up|get back|get this|get it|take care of)\b/;
const result=/^ (?:ready|done|finished|completed|sent|updated|reviewed)\b/;
const uncertainty=/[?;:"“”<>]|\b(?:if|unless|whether|maybe|may|might|try|probably|possibly|but|except|pending|waiting|not|never|cannot|instead|after|before|or|until|soon|when|depending|assuming|once)\b|n't\b|(?:^|\s)(?:если|но|или|не|пока|возможно|после|постараюсь|наверное|когда)(?=\s|[,.]|$)/u;
const dayWords=new Set([...weekdays.flat(),...months.flat(),"tomorrow","today","завтра","сегодня","послезавтра"]);

// Callers establish author and thread. A promise never proves completion.
// No promise -> null. An unsafe or missing deadline -> {day:null} for review.
export function promiseFromReply(comment) {
  if (typeof comment?.text!=="string") return null;
  const text=comment.text.normalize("NFKC").toLowerCase().replaceAll("ё","е").replaceAll("’","'")
    .replace(/\s+/gu," ").trim()
    .replace(/^(?:hi |hello |добрый день |здравствуйте )?@[\w.%+-]+@[\w.-]+\.[a-z]{2,}[,!. ]+/u,"")
    .replace(/^(?:hi|hello|добрый день|здравствуйте)(?: [\p{L}-]+)?[,!.] +/u,"")
    .replace(/[,!. ]+(?:thank you|thanks|спасибо)[.! ]*$/u,"").replace(/[.!]+$/u,"")
    .replace(/^(?:я|мы) /u,"");
  const signal=future.exec(text);
  if (!signal) return null;
  const base=localDay(comment.createdAt);
  const edited=localDay(comment.modifiedAt ?? comment.createdAt);
  const uncertain={day:null};
  if (!base || base!==edited || text.length>400 || signal.index!==0) return uncertain;
  const words=text.split(" ");
  // A single date must end the commitment. Do not pluck a date out of an
  // unrelated clause, a quote, another person's request or an alternative.
  for (let n=Math.min(3,words.length-1);n>0;n--) {
    const day=resolveDay(words.slice(-n).join(" "),base);
    if (!day) continue;
    const head=words.slice(0,-n).join(" ").replace(/ (?:by|on|до|в|во|к|ко|на)(?: (?:eod|end of day|концу дня))?$/u,"");
    const body=head.slice(signal[0].length);
    if (/^[a-z]/.test(head) && !(signal[0].endsWith(" be") ? result : task).test(body)) return uncertain;
    if (future.test(body) || uncertainty.test(head) || /[,.!/@\d]/u.test(head) ||
        / (?:of|from|for|about|regarding|dated|за|от|про)$/u.test(head) ||
        head.split(" ").some(w=>dayWords.has(w)) || day<base) return uncertain;
    return {day};
  }
  return uncertain;
}
