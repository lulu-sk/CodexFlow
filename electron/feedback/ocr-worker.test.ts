import { expect, it, vi } from "vitest";
import { PaddleOcrService } from "paddleocr";
import sharp from "sharp";

it("小字复核失败后再收一像素，保留原框，每图最多复核十次", async () => {
  const boxes=Array.from({length:6},(_,i)=>({x:i*32,y:0,width:28,height:20}));
  const run=vi.fn().mockResolvedValueOnce(boxes.map(box=>({box,text:"拼",confidence:.4})))
    .mockResolvedValueOnce([{text:"打开",confidence:.85}])
    .mockResolvedValueOnce([{text:"打开",confidence:.96}])
    .mockResolvedValue([]);
  const engine=vi.spyOn(PaddleOcrService,"createInstance").mockResolvedValue({
    detectionService:{run:async()=>boxes},recognitionService:{run},
    processRecognition:(items:unknown[])=>({lines:[items]}),
  } as unknown as PaddleOcrService);
  const postMessage=vi.fn(), on=vi.fn();
  Object.defineProperty(process,"parentPort",{configurable:true,value:{on,postMessage}});
  try {
    await import("./ocr-worker");
    const png=await sharp({create:{width:192,height:20,channels:3,background:"black"}}).png().toBuffer();
    await on.mock.calls[0][1]({data:{id:1,png}});
    expect(run).toHaveBeenCalledTimes(11);
    expect(run.mock.calls[2][1]).toEqual([{x:4,y:4,width:20,height:12}]);
    expect(postMessage.mock.calls[0][0].words[0][0]).toEqual({text:"打开",x:0,y:0,w:28,h:20});
  } finally {
    Reflect.deleteProperty(process,"parentPort");
    engine.mockRestore();
  }
});
