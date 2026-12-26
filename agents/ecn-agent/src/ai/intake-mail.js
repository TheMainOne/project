import {parentPort,workerData} from "node:worker_threads";
import MsgReader from "@kenjiuno/msgreader";
import PostalMime from "postal-mime";

const bytes=Buffer.from(workerData.bytes);
const outlook=workerData.mime==="message/msg";
const mail=outlook ? new MsgReader.default(bytes).getFileData() : await PostalMime.parse(bytes);
const body=(outlook ? mail.body : mail.text) || "";
const plain=body.trim() || (typeof mail.html==="string" ? mail.html.replace(/<[^>]{0,1024}>/g," ").trim() : "");
const text=plain ? [mail.subject,plain].filter(Boolean).join("\n") : "";
parentPort.postMessage({text:text.slice(0,40000),partial:Boolean(mail.attachments?.length || text.length>40000)});
