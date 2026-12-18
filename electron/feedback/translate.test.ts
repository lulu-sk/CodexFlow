import { afterEach, expect, it, vi } from "vitest";
import { translateText } from "./translate";
import { recentCapture } from "./recentCapture";
import { languageOf, systemTarget } from "./translationLanguages";

afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});

it("提示符、版本、独立路径和数值保留原文，更新说明仍翻译",async()=>{
  const fixed=">_\nExample Client (v1.2.3)\n./demo/subfolder\n~/shared/docs\n0xA0FE\n2026-07-01 08:30\n1.\nv2.1";
  const request=vi.fn().mockResolvedValue({ok:true,json:async()=>["更新到 2.1","路径不存在"].map(text=>({translations:[{text,to:"zh-Hans"}]}))});
  expect((await translateText({text:fixed,to:"zh-Hans"},request)).text).toBe(fixed);
  expect(request).not.toHaveBeenCalled();
  const text=fixed+"\nUpdate to v2.1\n./demo is missing";
  expect((await translateText({text,to:"zh-Hans"},request)).text).toBe(fixed+"\n更新到 2.1\n路径不存在");
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual(["Update to v2.1","./demo is missing"]);
});

it("相同正文复用翻译，保留本次截图里的数字，切换方向和服务重新提交",async()=>{
  const reuse=recentCapture<Awaited<ReturnType<typeof translateText>>>();
  const request=vi.fn().mockResolvedValue({ok:true,json:async()=>[{translations:[{text:"重试",to:"zh-Hans"}]}]});
  const input={text:"Retry\n1",to:"zh-Hans"};
  await translateText(input,request,reuse);
  expect((await translateText({...input,text:"2\nRetry"},request,reuse)).text).toBe("2\n重试");
  expect(request).toHaveBeenCalledOnce();
  await translateText({...input,from:"en"},request,reuse);
  request.mockResolvedValueOnce({ok:true,json:async()=>[[["重试"]]]});
  await translateText({...input,from:"en",provider:"google"},request,reuse);
  expect(request).toHaveBeenCalledTimes(3);
});

it("相同图合并并发，空结果、出错、换图和超时后可再识别",async()=>{
  vi.useFakeTimers();
  const reuse=recentCapture<string[]>();
  const run=vi.fn().mockRejectedValueOnce(Error("busy")).mockResolvedValueOnce([]).mockResolvedValue(["文字"]);
  const png=Buffer.from([1,2]);
  await expect(reuse(png,run)).rejects.toThrow("busy");
  expect(await reuse(png,run)).toEqual([]);
  const first=reuse(png,run);
  expect(reuse(Buffer.from(png),run)).toBe(first);
  expect(await first).toEqual(["文字"]);
  vi.advanceTimersByTime(30001);
  await reuse(png,run);
  await reuse(Buffer.from([1,3]),run);
  expect(run).toHaveBeenCalledTimes(5);
});

it("长截图同时最多提交两批，后批先返回也按原文排列",async()=>{
  const rows=Array.from({length:211},(_,i)=>"Row "+i);
  let release!:()=>void;
  const hold=new Promise<void>(resolve=>{release=resolve;});
  const request=vi.fn(async(_url:string,options:RequestInit)=>{
    const batch:string[]=JSON.parse(String(options.body));
    if (batch[0]===rows[0]) await hold;
    return Response.json(batch.map(row=>({translations:[{to:"de",text:"DE "+row}]})));
  });
  const pending=translateText({text:rows.join("\n"),to:"de"},request);
  expect(request).toHaveBeenCalledTimes(2);
  release();
  expect((await pending).text.split("\n")).toEqual(rows.map(row=>"DE "+row));
  expect(request).toHaveBeenCalledTimes(3);
});

it("同批按行翻译，去重后仍按原位置还原重复行和空行",async()=>{
  const request=vi.fn().mockResolvedValue({ok:true,json:async()=>["打开","重试\n一次"].map(text=>({translations:[{text,to:"zh-Hans"}]}))});
  vi.stubGlobal("fetch",request);
  expect((await translateText({text:"Open\nRetry\n\n Open",to:"zh-Hans"})).text).toBe("打开\n重试 一次\n\n 打开");
  expect(request.mock.calls[0][1].body).toBe('["Open","Retry"]');
});

it("翻译只向固定目标发送指定原文，不发送图片或附加参数",async()=>{
  const request=vi.fn().mockResolvedValue({ok:true,json:async()=>[{translations:[{text:"重试",to:"zh-Hans"}]}]});
  vi.stubGlobal("fetch",request);
  const value={text:"Retry",to:"zh-Hans",png:[12],url:"https://example.invalid"};
  expect((await translateText(value)).text).toBe("重试");
  expect(request).toHaveBeenCalledWith("https://edge.microsoft.com/translate/translatetext?api-version=3.0&to=zh-Hans",
    expect.objectContaining({method:"POST",body:'["Retry"]',redirect:"error",credentials:"omit"}));
});

it("单独成行的邮箱和网址留在本机，保留原位置和换行",async()=>{
  const request=vi.fn().mockResolvedValue({ok:true,json:async()=>["打开","重试"].map(text=>({translations:[{text,to:"zh-Hans"}]}))});
  vi.stubGlobal("fetch",request);
  const addresses="demo@example.test\r\nhttps://example.test/path";
  expect((await translateText({text:addresses,to:"zh-Hans"})).text).toBe(addresses);
  expect(request).not.toHaveBeenCalled();
  expect((await translateText({text:"Open\n"+addresses+"\nRetry",to:"zh-Hans"})).text).toBe("打开\n"+addresses+"\n重试");
  expect(request.mock.calls[0][1].body).toBe('["Open","Retry"]');
});

it("无效参数不联网，限流或空译文不冒充成功",async()=>{
  const request=vi.fn().mockResolvedValueOnce({ok:false,status:429}).mockResolvedValueOnce({ok:true,json:async()=>[]});
  vi.stubGlobal("fetch",request);
  for (const input of [{text:"  ",to:"en"},{text:"abc",to:"fr&to=en"},{text:"abc",to:"fr",from:"en&to=it"},{text:"a".repeat(10001),to:"en"}])
    await expect(translateText(input)).rejects.toThrow();
  await expect(translateText({text:"test",to:"en",provider:"other" as never})).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  await expect(translateText({text:"示例",to:"en"})).rejects.toThrow();
  await expect(translateText({text:"示例",to:"en"})).rejects.toThrow();
});

it("系统语言区分简繁，原文同语时优先选第二门语言",()=>{
  expect(systemTarget(["zz","zh-Hant-TW"])).toBe("zh-Hant");
  expect(languageOf("zh_HK")).toBe("zh-Hant");
  expect(languageOf("zh-Hans-CN")).toBe("zh-Hans");
  expect(systemTarget(["fr-FR","ja-JP"],"fr")).toBe("ja");
  expect(systemTarget(["en-US"],"en")).toBe("zh-Hans");
  expect(systemTarget(["ja-JP"])).toBe("ja");
});

it("微软按正文长度汇总检测结果，指定源语言时传入正确方向",async()=>{
  const request=vi.fn().mockResolvedValue({ok:true,json:async()=>["en","ja"].map(language=>({detectedLanguage:{language},translations:[{to:"de",text:"Test"}]}))});
  const input={text:"OK\n設定を開いてください",to:"de"};
  expect((await translateText(input,request)).detected).toBe("ja");
  await translateText({...input,from:"ja"},request);
  expect(request.mock.calls[1][0]).toContain("to=de&from=ja");
});

it("Google 仅通过正文提交，完整还原分段与去重，拒绝错行且不转发",async()=>{
  const request=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>[[["一\n"],["二"]],null,"zh-CN"]})
    .mockResolvedValueOnce({ok:true,json:async()=>[[["错行"]]]});
  vi.stubGlobal("fetch",request);
  const input={text:"first\nsecond\nfirst",from:"en",to:"zh-Hant",provider:"google" as const};
  expect(await translateText(input)).toEqual({text:"一\n二\n一",detected:"zh-Hans"});
  const [url,options]=request.mock.calls[0];
  expect(url).toBe("https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl=en&tl=zh-TW");
  expect(options.body.get("q")).toBe("first\nsecond");
  expect(options).toMatchObject({method:"POST",credentials:"omit",redirect:"error"});
  await expect(translateText(input)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(2);
});
