import { utilityProcess } from "electron";
import path from "node:path";
import { recognize, selectableWords, type PinWord } from "./ocr";
import { recentCapture } from "./recentCapture";
import { joinsWithoutSpace } from "./translationLanguages";

type Result = {id:number; words?:PinWord[][]};
const recentWords = recentCapture<PinWord[][]>();
let worker: Electron.UtilityProcess | undefined;
let serial = 0;
let idle: NodeJS.Timeout | undefined;
const pending = new Map<number,(result?:Result) => void>();

/** 从最后一项任务完成开始计时，避免长任务错过回收时机。 */
function releaseLater(child:Electron.UtilityProcess) {
  clearTimeout(idle);
  idle = setTimeout(() => {
    if (!pending.size && child === worker) {
      worker = undefined;
      child.kill();
    }
  },60000);
}

/** 预热模型，不采集图片。切换窗口时共用一个识别进程。 */
export function prepareReader() {
  if (!worker) {
    const child = worker = utilityProcess.fork(path.join(__dirname,"ocr-worker.js"),[],{serviceName:"Capture OCR"});
    child.on("message", (result:Result) => pending.get(result.id)?.(result));
    child.once("exit", () => {
      if (worker !== child) return;
      worker = undefined;
      for (const finish of pending.values()) finish();
    });
  }
  releaseLater(worker);
  return worker;
}

/** 同一张图的文字、选字与翻译只跑一次识别，始终保留原始字框。 */
async function inferWords(png: Buffer) {
  const result = await new Promise<Result | undefined>(resolve => {
    const id = ++serial;
    const child = prepareReader();
    const timeout = setTimeout(() => { child.kill(); pending.get(id)?.(); },20000);
    pending.set(id, value => {
      clearTimeout(timeout);
      pending.delete(id);
      if (child===worker && !pending.size) releaseLater(child);
      resolve(value);
    });
    try { child.postMessage({id,png}); } catch { pending.get(id)?.(); }
  });
  if (!result?.words) throw Error("OCR");
  return result.words;
}

/** 复制时保留明显的分栏和段间空行，不在紧邻的汉字或标点前插入空格。 */
export function captureText(lines: PinWord[][]) {
  const rows: string[] = [];
  let bottom = 0, height = 0;
  for (const line of lines) {
    if (!line.length) continue;
    const first = line[0];
    if (rows.length && first.y - bottom > Math.max(height, first.h) * 1.4) rows.push("");
    let row = first.text.trim();
    height = first.h;
    bottom = first.y + first.h;
    for (let i = 1; i < line.length; i++) {
      const prev = line[i - 1], word = line[i];
      const gap = word.x - prev.x - prev.w;
      const text = word.text.trim();
      row += (gap > Math.max(prev.h, word.h) * 1.4 ? "\t" : joinsWithoutSpace(row, text) ? "" : " ") + text;
      height = Math.max(height, word.h);
      bottom = Math.max(bottom, word.y + word.h);
    }
    rows.push(row);
  }
  return rows.join("\n").trim();
}

/** 识别进程启动失败、超时或模型无结果时，仍可用系统语言包识别。 */
export async function readCapture(executable:string,png:Buffer,boxes:false):Promise<string>;
export async function readCapture(executable:string,png:Buffer,boxes:true):Promise<PinWord[][]>;
export async function readCapture(executable:string,png:Buffer,boxes:boolean) {
  if (pending.size>=4) throw Error("OCR busy");
  const words = await recentWords(png, () => inferWords(png)).catch(() => undefined);
  if (words?.length) return boxes ? words : captureText(words);
  if (process.platform !== "win32" && words) return boxes ? [] : "";
  return boxes ? selectableWords(executable,png) : recognize(executable,png);
}
