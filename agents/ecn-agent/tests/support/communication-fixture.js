export const owner="author@example.test";
export const requests=[
  {email:"qa@example.test",quote:"Which drawing revision should we use?",subject:"Ревизия чертежа",question:"Which drawing revision should we use?"},
  {email:"purchasing@example.test",quote:"What is the vendor lead time?",subject:"Срок поставки",question:"Could you please confirm the vendor lead time?"},
];
export function originalRequest() {
  return {id:21,parentId:1000,parentType:"ROW",comments:[{id:31,discussionId:21,
    createdAt:"2025-01-01T00:00:00.000Z",createdBy:{email:owner,name:"Synthetic Author"},
    text:requests.map(r=>"@"+r.email+" "+r.quote).join(" ")}]};
}
export function openRequests() {
  return {topics:requests.map(r=>({subject:r.subject,requests:["C31"],requestQuote:r.quote,status:"open",
    evidence:[{id:"C31",quote:r.quote}],reason:"Ожидается ответ.",recipients:[r.email],question:r.question})),nonRequests:[],unrelated:[]};
}
