import { isLanguage, languageOf, type Language, type TranslationRequest, type TranslationResult } from "./translationLanguages";
import type { recentCapture } from "./recentCapture";

/** Google 的简繁体、挪威语及菲律宾语使用不同代码。 */
function googleCode(code:string) {
  return code==="zh-Hans"?"zh-CN":code==="zh-Hant"?"zh-TW":code==="nb"?"no":code==="fil"?"tl":code;
}

type Request=(url:string,options:RequestInit)=>Promise<Response>;

/** 仅过滤整行的非正文，带版本号的更新说明等自然语言仍需翻译。 */
function needsTranslation(text:string) {
  if (!/\p{L}/u.test(text)) return false;
  if (/^(?:https?:\/\/\S+|[^\s@]+@[^\s@]+\.[^\s@]+)$/i.test(text)) return false;
  if (/^(?:[a-z]:[\\/]|\\\\|~?\/[^\s/]+\/|\.{1,2}[\\/])(?:[^\r\n]*[\\/])?\S*$/i.test(text)) return false;
  if (/^(?:v?\d+(?:\.\d+)+(?:[-+][\w.-]+)?|[a-f\d]{12,}|0x[a-f\d]+)$/i.test(text)) return false;
  return !/^(?:[>_$#❯»]+\s*)?[A-Z][\w.+-]*(?:\s+[A-Z][\w.+-]*){0,4}\s*[(（]v?\d+(?:\.\d+)+(?:[-+][\w.-]+)?[)）]$/.test(text);
}

/** 仅手动翻译时提交文字。固定目标、禁止重定向，不把正文放入网址或错误消息。 */
export async function translateText(value:TranslationRequest,request:Request=fetch,reuse?:ReturnType<typeof recentCapture<TranslationResult>>):Promise<TranslationResult> {
  if (typeof value?.text !== "string" || !value.text.trim() || value.text.length > 10000 ||
      !isLanguage(value.to) || (value.from!==undefined && value.from!=="auto" && !isLanguage(value.from)) ||
      (value.provider!==undefined && value.provider!=="microsoft" && value.provider!=="google")) throw Error("translation input");
  const {text,to,from="auto",provider="microsoft"}=value;
  const parts=text.split(/(\r?\n)/);
  const unique=[...new Set(parts.map(s=>s.trim()).filter(needsTranslation))];
  if (!unique.length || from===to) return {text};
  // 复用范围限于同一服务、同一方向、完全一致的正文。路径等本地内容不进入译文缓存。
  const run=()=>translateRows(unique,to,from,provider==="google",request);
  const result=await (reuse ? reuse(JSON.stringify([provider,from,to,unique]),run) : run());
  const lines=result.text.split("\n");
  const translated=new Map(unique.map((row,i)=>[row,lines[i]]));
  return {detected:result.detected,text:parts.map(part=>{
    const row=part.trim(),line=translated.get(row);
    return line ? part.replace(row,()=>line) : part;
  }).join("")};
}

/** 按原始次序回填结果，长截图最多两批并发，避免排队叠加网络延迟。 */
async function translateRows(unique:string[],to:Language,from:string,google:boolean,request:Request) {
  // shortcut: 两家免密钥端点都可能限流，失败时由用户决定是否换服务。
  const options:RequestInit={method:"POST",redirect:"error",credentials:"omit",signal:AbortSignal.timeout(12000)};
  const translated:string[]=[];
  const weights=new Map<Language,number>();
  /** 两种响应都要验证行数，防止某一行缺失导致整页错位。 */
  async function submit(batch:string[],offset:number) {
    const response = google ? await request("https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl="+googleCode(from)+"&tl="+googleCode(to), {
      ...options,body:new URLSearchParams({q:batch.join("\n")}),
    }) : await request("https://edge.microsoft.com/translate/translatetext?api-version=3.0&to="+to+(from==="auto"?"":"&from="+from), {
      ...options,headers:{"Content-Type":"application/json"},body:JSON.stringify(batch),
    });
    if (!response.ok) throw Error("translation unavailable");
    const data = await response.json();
    if (!Array.isArray(data)) throw Error("translation incomplete");
    // Google 可能把多行放进同一段，先复原换行，再校验行数，防止译文错位。
    const lines=google ? data[0].map((part:unknown)=>{
      if (!Array.isArray(part) || typeof part[0]!=="string") throw Error("translation incomplete");
      return part[0];
    }).join("").trim().split(/\r?\n/) : data.map(item=>{
      const result=item?.translations?.[0];
      if (result?.to!==to) throw Error("translation language");
      return result.text;
    });
    if (lines.length!==batch.length) throw Error("translation incomplete");
    batch.forEach((row,j)=>{
      const text=lines[j];
      if (typeof text!=="string" || !text.trim()) throw Error("translation empty");
      translated[offset+j]=text.trim().replace(/[\r\n]+/g," ");
      const lang=languageOf(google ? data[2] : data[j]?.detectedLanguage?.language);
      if (lang) weights.set(lang,(weights.get(lang)??0)+row.length);
    });
  }
  if (google && unique.some(row=>row.length>4800)) throw Error("translation line too long");
  for (let i=0;i<unique.length;) {
    const pending:Promise<void>[]=[];
    while (pending.length<2 && i<unique.length) {
      const start=i;
      let length=0;
      while (i<unique.length && i-start<100 && (!google || length+unique[i].length<=4800)) length+=unique[i++].length+1;
      pending.push(submit(unique.slice(start,i),start));
    }
    await Promise.all(pending);
  }
  const detected=[...weights].sort((a,b)=>b[1]-a[1])[0]?.[0];
  return {text:translated.join("\n"),detected};
}
