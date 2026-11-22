import { describe, expect, it } from "vitest";

import {
  mergeHistoryInlineImageWithPathFallback,
  resolveHistoryInlineImageRenderState,
  toHistoryInlineImageFallbackSrc,
  toHistoryInlineImagePreviewSrc,
} from "./history-inline-images";

describe("web/features/history/history-inline-images", () => {
  it("索引详情只用当前轮次可唯一配对的内嵌图，筛选和重复路径都不会串图", () => {
    const localPath = "/home/example/shared.png";
    const label = { type: "text", text: localPath };
    const first = "data:image/png;base64,AAAA";
    const second = "data:image/png;base64,BBBB";
    const session = [
      { role: "assistant", turnId: "first", content: [label] },
      { role: "tool", turnId: "first", content: [{ type: "image", text: "第一张", localPath, src: first }] },
      { role: "assistant", turnId: "second", content: [label] },
      { role: "tool", turnId: "second", content: [{ type: "image", text: "第二张", localPath, src: second }] },
      { role: "assistant", turnId: "unrelated", content: [label] },
    ];
    const views = [0, 2, 4].map((originalIndex) => ({ messageKey: String(originalIndex), originalIndex, message: session[originalIndex] }));
    const matches = resolveHistoryInlineImageRenderState(views, 100, true, session).matchesByTextItemKey;
    expect(matches.get("0:content:0")?.[0].image.src).toBe(first);
    expect(matches.get("2:content:0")?.[0].image.src).toBe(second);
    expect(matches.get("4:content:0")?.[0].image.src).toBe("file:///home/example/shared.png");
    expect(matches.get("4:content:0")?.[0].image.fallbackSrc).toBeUndefined();

    session.push({ ...session[3], turnId: "first" });
    const ambiguous = resolveHistoryInlineImageRenderState(views, 100, true, session).matchesByTextItemKey;
    expect(ambiguous.get("0:content:0")?.[0].image.src).toBe("file:///home/example/shared.png");
    expect(ambiguous.get("0:content:0")?.[0].image.fallbackSrc).toBeUndefined();
  });

  it("大量非图片路径前后仍正确配对图片，不把普通文件尾部纳入图片路径", () => {
    const nonImagePaths = Array.from({ length: 10_000 }, (_, index) => `/home/example/project/file-${index}.ts`).join(" ");
    const localPath = "/home/example/project/screen shot.PNG";
    const state = resolveHistoryInlineImageRenderState([{
      messageKey: "long-message",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: `${nonImagePaths}\r\n${localPath} ${nonImagePaths}` },
          { type: "image", text: "图片", localPath, src: "data:image/png;base64,AAAA" },
        ],
      },
    }]);
    expect(state.matchesByTextItemKey.get("long-message:content:0")?.map((match) => match.path)).toEqual([localPath]);
    expect([...state.hiddenImageItemKeys]).toEqual(["long-message:content:1"]);
    expect(state.hiddenTextItemKeys.size).toBe(0);
  });

  it.each(["\n", "\r", "\"", "'", "`"])("图片识别保留分隔符 %j 两侧的路径与配对顺序", (separator) => {
    const paths = ["/home/example/first image.jpeg", "\\\\server\\share\\second image.svg"];
    const state = resolveHistoryInlineImageRenderState([{
      messageKey: "separated-message",
      message: {
        role: "user",
        content: [
          { type: "text", text: `前文 ${paths[0]}${separator}${paths[1]} 后文` },
          ...paths.map((localPath) => ({ type: "image", text: "图片", localPath, src: "data:image/png;base64,AAAA" })),
        ],
      },
    }]);
    expect(state.matchesByTextItemKey.get("separated-message:content:0")?.map((match) => match.path)).toEqual(paths);
  });

  it("旧格式图片标签中的路径与外层标签重叠时只消费一张图片", () => {
    const state = resolveHistoryInlineImageRenderState([{
      messageKey: "legacy-message",
      message: {
        role: "user",
        content: [
          { type: "text", text: "<image name=[/home/example/first.png]>\n</image>\n[Image #2]" },
          { type: "image", text: "图片一", src: "data:image/png;base64,AAAA" },
          { type: "image", text: "图片二", src: "data:image/png;base64,BBBB" },
        ],
      },
    }]);
    expect(state.matchesByTextItemKey.get("legacy-message:content:0")?.map((match) => match.image.src))
      .toEqual(["data:image/png;base64,AAAA", "data:image/png;base64,BBBB"]);
  });

  it.each([1, 2, 4, 8])("多路径工具文本每段 %i 个反斜杠时，前端仍正确识别两张图片", (count) => {
    const separator = "\\".repeat(count);
    const text = `Get-Item -LiteralPath 'C:${separator}workspace${separator}fixtures${separator}notes.txt','C:${separator}workspace${separator}fixtures${separator}image-a.png','C:${separator}workspace${separator}fixtures${separator}image-b.png'`;
    const paths = ["C:\\workspace\\fixtures\\image-a.png", "C:\\workspace\\fixtures\\image-b.png"];
    const state = resolveHistoryInlineImageRenderState([{
      messageKey: "message",
      message: {
        role: "assistant", content: [
          { type: "text", text },
          ...paths.map((localPath) => ({ type: "image", text: "图片", localPath, src: "data:image/png;base64,AAAA" })),
        ],
      },
    }]);
    expect(state.matchesByTextItemKey.get("message:content:0")?.map((match) => match.path)).toEqual(paths);
  });

  it("工具转义路径与旧缓存图片均规整，保留网络路径前缀", () => {
    const rawPath = "C:\\\\workspace\\\\image.png";
    expect(toHistoryInlineImagePreviewSrc(rawPath)).toBe("file:///C:/workspace/image.png");
    expect(toHistoryInlineImageFallbackSrc(rawPath)).toBe("file:///mnt/c/workspace/image.png");
    expect(toHistoryInlineImagePreviewSrc("\\\\\\\\server\\\\share\\\\image.png"))
      .toBe("file://server/share/image.png");
    const image = mergeHistoryInlineImageWithPathFallback({
      type: "image", localPath: rawPath, text: `图片\n路径: ${rawPath}`, src: "file:///C://workspace//image.png",
    }, rawPath);
    expect(image.localPath).toBe("C:\\workspace\\image.png");
    expect(image.text).toBe("图片\n路径: C:\\workspace\\image.png");
    expect(image.src).toBe("file:///C:/workspace/image.png");
  });

  it("Windows 盘符路径会稳定映射为本地 file:///C:/ 预览地址", () => {
    const input = "C:\\Users\\demo\\image-example.png";
    expect(toHistoryInlineImagePreviewSrc(input)).toBe("file:///C:/Users/demo/image-example.png");
    expect(toHistoryInlineImageFallbackSrc(input)).toBe("file:///mnt/c/Users/demo/image-example.png");
  });

  it("/mnt 形式路径会保留原始预览并提供 Windows 盘符回退", () => {
    const input = "/mnt/c/Users/demo/image-example.png";
    expect(toHistoryInlineImagePreviewSrc(input)).toBe("file:///mnt/c/Users/demo/image-example.png");
    expect(toHistoryInlineImageFallbackSrc(input)).toBe("file:///C:/Users/demo/image-example.png");
  });

  it("本地图片失效时会优先回退到会话内图片数据", () => {
    const localPath = "C:\\workspace\\fixtures\\missing-image.png";
    const dataUrl = "data:image/png;base64,QUFB";
    const merged = mergeHistoryInlineImageWithPathFallback({
      type: "image",
      text: `图片\n路径: ${localPath}`,
      src: "file:///C:/workspace/fixtures/missing-image.png",
      fallbackSrc: dataUrl,
      localPath,
      mimeType: "image/png",
    }, localPath);

    expect(merged.src).toBe("file:///C:/workspace/fixtures/missing-image.png");
    expect(merged.fallbackSrc).toBe(dataUrl);
  });

  it.each([
    "data:image/png;base64,QUFB",
    "codexflow-history-image:embedded",
    "codexflow-resource:" + "a".repeat(64),
    "codexflow-history://capability/embedded",
  ])("同一路径的首条图片没有内嵌数据时，复用后续带回退的图片（%s）", (fallbackSrc) => {
    const localPath = "C:\\workspace\\fixtures\\missing-image.png";
    const src = "file:///C:/workspace/fixtures/missing-image.png";
    const state = resolveHistoryInlineImageRenderState([{
      messageKey: "message",
      message: { role: "user", content: [
        { type: "text", text: `[Image #1]\n${localPath}\n${localPath}` },
        { type: "image", text: "图片", localPath, src, fallbackSrc: "file:///mnt/c/workspace/fixtures/missing-image.png" },
        { type: "image", text: "图片", localPath, src, fallbackSrc },
      ] },
    }]);

    const matches = state.matchesByTextItemKey.get("message:content:0")!;
    expect(matches).toHaveLength(3);
    expect(matches.map((match) => match.image.fallbackSrc)).toEqual([fallbackSrc, fallbackSrc, fallbackSrc]);
    expect([...state.hiddenImageItemKeys].sort()).toEqual(["message:content:1", "message:content:2"]);
  });

  it.each(["data:image/png;base64,QUFB", "codexflow-history-image:embedded"])("同一路径的会话图片直接作为主图时仍优先使用（%s）", (src) => {
    const localPath = "C:\\workspace\\fixtures\\missing-image.png";
    const state = resolveHistoryInlineImageRenderState([{
      messageKey: "message",
      message: { role: "user", content: [
        { type: "text", text: localPath },
        { type: "image", text: "图片", localPath, src: "file:///C:/workspace/fixtures/missing-image.png" },
        { type: "image", text: "图片", localPath, src },
      ] },
    }]);
    expect(state.matchesByTextItemKey.get("message:content:0")?.[0].image.src).toBe(src);
  });
});
