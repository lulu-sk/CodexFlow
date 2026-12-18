import { readFile } from "node:fs/promises";
import { InferenceSession, Tensor } from "onnxruntime-node";
import { normalizeInputToRgb, PaddleOcrService, parseRecognitionDictionary, type Box, type OrtModule, type RecognitionResult } from "paddleocr";
import sharp from "sharp";

/** 词表是固定版本识别模型的末尾元数据，校验长度后再使用，避免错位解码。 */
async function loadEngine() {
  const [det,rec] = await Promise.all([
    readFile(require.resolve("@deepailab/ocr-detector/PP-OCRv6_det_small.onnx")),
    readFile(require.resolve("@deepailab/ocr-recognizer/PP-OCRv6_rec_small.onnx")),
  ]);
  const tag = Buffer.from("character\x12\xc2\xc9\x04", "latin1");
  const offset = rec.lastIndexOf(tag);
  if (offset < 0) throw Error("dictionary");
  const charactersDictionary = parseRecognitionDictionary(rec.toString("utf8",offset+tag.length));
  if (charactersDictionary.length !== 18708) throw Error("dictionary");
  return PaddleOcrService.createInstance({
    modelPreset:"PP-OCRv6_small",
    // 这两个模型只用张量，运行库的通用类型还包含序列等非张量输入。
    ort:{ Tensor, InferenceSession:{ create: (b:ArrayBuffer) => InferenceSession.create(b,{intraOpNumThreads:4}) } } as OrtModule,
    detection:{ modelBuffer:det.buffer as ArrayBuffer,limitType:"max",maxSideLength:1536 },
    recognition:{ modelBuffer:rec.buffer as ArrayBuffer,charactersDictionary },
  });
}

/** 引擎会把同批的短词补到最长行的宽度。按宽高比分组，保留原分辨率和模型字典。 */
async function readPositioned(ocr:PaddleOcrService,input:{data:Buffer;width:number;height:number},maxSideLength:number) {
  const image=normalizeInputToRgb(input);
  const boxes=await ocr.detectionService!.run(image,{maxSideLength});
  const groups=new Map<number,Box[]>();
  for (const box of boxes) {
    // 模型默认最小输入为 320 × 48，短词无需再细分。
    const bucket=Math.ceil(box.width*48/(box.height*320));
    if (!groups.has(bucket)) groups.set(bucket,[]);
    groups.get(bucket)!.push(box);
  }
  const items:RecognitionResult[]=[];
  for (const group of groups.values()) items.push(...await ocr.recognitionService!.run(image,group));
  // 小按钮的边缘常被识别成笔画。只复核少量低分短词，保留选字和翻译用的原框。
  let remaining=10;
  for (const item of items) {
    if (!remaining) break;
    const {x,y,width:w,height:h,points}=item.box;
    if (item.confidence>=.8 || w<10 || h<12 || w>4*h || h>1.5*w ||
        (points && Math.abs(points[0].y-points[1].y)>1)) continue;
    const inset=Math.round(Math.min(w,h)*.13);
    try {
      // 小字仍不可靠时多收一像素，两次尝试共用整张图的复核上限。
      const maxInset=h<=32 ? inset+1 : inset;
      for (let margin=inset; margin<=maxInset && remaining>0; margin++) {
        remaining--;
        const [alt]=await ocr.recognitionService!.run(image,[{x:x+margin,y:y+margin,width:w-margin*2,height:h-margin*2}]);
        if (alt && alt.confidence>=.9 && alt.text.trim() && alt.text.length>=item.text.length) {
          item.text=alt.text;
          item.confidence=alt.confidence;
          break;
        }
      }
    } catch { break; } // 复核失败仍返回首轮结果。
  }
  // 先沿纵轴还原阅读顺序，再按同行的横坐标排回原列。
  const result=ocr.processRecognition(items.sort((a,b)=>a.box.y-b.box.y));
  for (const line of result.lines) line.sort((a,b)=>a.box.x-b.box.x);
  return result;
}

const engine = loadEngine().catch(() => null);
const port = process.parentPort;
// 在独立进程解码，只保留模型，不缓存图片和识别结果。
port.on("message",async ({data}) => {
  try {
    const ocr = await engine;
    if (!ocr) throw Error("engine");
    const image = sharp(Buffer.from(data.png),{limitInputPixels:32000000}).flatten({background:"white"}).toColourspace("srgb");
    const {data:pixels,info} = await image.raw().toBuffer({resolveWithObject:true});
    // 检测时适当缩小高分屏选区，降低边框干扰和耗时，识字仍从原图裁切。
    const {width,height}=info;
    const maxSideLength=Math.min(1536,Math.max(512,Math.round(Math.max(width,height)*.75)));
    const input={data:pixels,width,height};
    const result = await readPositioned(ocr,input,maxSideLength);
    const words = result.lines.map(line => line.map(({text,box}) => ({text,x:box.x,y:box.y,w:box.width,h:box.height})));
    port.postMessage({id:data.id,words});
  } catch { port.postMessage({id:data.id}); }
});
