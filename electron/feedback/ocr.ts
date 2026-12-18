import { spawn } from "node:child_process";

/** 只初始化系统引擎，收到一张图片后即退出，不保留上次的识别内容。 */
function startOcr(executable: string) {
  const child = spawn(executable, ["ocr"], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  child.once("error", () => child.kill());
  child.stdin.on("error", () => child.kill());
  return child;
}

/** 每次请求独占一条管道，文字和坐标不会在并发请求间串用。 */
export async function recognize(executable: string, png: Buffer, boxes = false): Promise<string> {
  if (process.platform !== "win32") throw Error("Windows OCR");
  const child = startOcr(executable);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => child.kill(), 20000);
    let output = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
    child.once("error", reject);
    child.stdin.once("error", reject);
    child.once("close", code => {
      clearTimeout(timeout);
      if (code === 0) resolve(boxes ? output.trim() : output.trim().replace(/(\p{Script=Han}) +(?=\p{Script=Han})/gu,"$1"));
      else reject(Error("OCR"));
    });
    const header = Buffer.alloc(5);
    header[0] = Number(boxes);
    header.writeUInt32LE(png.length, 1);
    child.stdin.write(header);
    child.stdin.end(png);
  });
}

export type TextBox = { x: number; y: number; w: number; h: number; sensitive: boolean; match?: string };

/** 识别结果只返回文字位置，合并被识别器拆开的邮箱、电话和凭据。 */
export function classify(words: Array<Omit<TextBox, "sensitive"> & { text: string }>): TextBox[] {
  const line = words.map(w => w.text).join("");
  const hits = [...line.matchAll(/[a-z\d._%+-]+@[a-z\d.-]+\.[a-z]{2,}|(?:\+?\d[\d()-]{9,18}\d)|(?:sk-|gh[pousr]_|github_pat_|AKIA)[a-z\d_-]{8,}|(?:password|token|secret|密码|密钥|验证码)[:：=].+|[a-z]:[\\/]users[\\/][^\\/]+/gi)];
  let offset = 0;
  return words.map(({ text, x, y, w, h }) => {
    const start = offset;
    offset += text.length;
    const sensitive = hits.some(hit => hit.index! < offset && hit.index! + hit[0].length > start);
    return { x, y, w, h, sensitive };
  });
}

export type PinWord = { text: string; x: number; y: number; w: number; h: number };

/** 仅贴图主动开启文字选择时返回文字和位置。 */
export async function selectableWords(executable: string, png: Buffer): Promise<PinWord[][]> {
  const output = await recognize(executable,png,true);
  return output ? output.split(/\r?\n/).map(row => JSON.parse(row)) : [];
}

/** 在本机识别，临时的明文不传回截图界面。 */
export async function detect(executable: string, png: Buffer) {
  const lines = await selectableWords(executable,png);
  const ids = new Map<string, number>();
  return lines.flatMap(words => {
    const boxes = classify(words);
    for (let i=0; i<boxes.length;) {
      let end = i+1;
      while (end < boxes.length && boxes[end].sensitive === boxes[i].sensitive) end++;
      const key = words.slice(i,end).map(w => w.text).join("");
      if (!ids.has(key)) ids.set(key,ids.size);
      for (; i<end; i++) boxes[i].match = String(ids.get(key));
    }
    return boxes;
  });
}
