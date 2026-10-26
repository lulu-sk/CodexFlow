# 长会话详情的图片标记扫描优化

## 已确认的问题

历史详情在应用执行过程折叠前，会先为筛选后的消息建立图片配对关系。原图片路径正则遇到大量非图片文件路径时，会从每个候选路径开始反复扫描后续正文。即使最终没有图片、过程内容会被折叠，识别仍在界面主线程同步执行，可能阻塞详情显示和其他操作。

本轮不将该问题视为所有长会话等待的唯一原因，也未测量实际窗口从点击到首屏的完整时间。

## 修改

- 先按原路径规则不能跨越的换行、引号和反引号分段，跳过不含图片扩展名的片段，并排除最后一个扩展名之后的普通文本尾部，再执行原有路径识别。
- 图片标记按起点排序后，重叠检查只比较最后一个已接收标记，避免每次扫描全部已接收项。
- 保留原文位置、带空格的路径、转义路径、网络共享路径以及旧图片占位符的配对规则。

## 隔离测量

分别打包修改前后的真实 `resolveHistoryInlineImageRenderState`（图片配对入口），在独立 Node.js 进程中使用相同数据各测三次，取中位数。数据均为生成的通用示例，不含真实会话。

| 输入 | 字符数 | 原实现 | 新实现 |
| --- | ---: | ---: | ---: |
| 一万个空格分隔的 `/home/example/project/src/file-N.ts` 路径 | 388,889 | 1410.72 毫秒 | 0.56 毫秒 |
| 上述路径、换行、一个图片路径、空格及上述路径尾部 | 777,803 | 2832.76 毫秒 | 2.11 毫秒 |
| 一万个空格分隔的 `[Image #N]` 标签 | 138,889 | 50.20 毫秒 | 8.52 毫秒 |

这些结果只反映图片标记扫描与配对成本，不代表文件读取、跨进程传输、正文渲染或整个详情页面的提速比例。

## 验证

- 六个相关测试文件、42 项测试全部通过，覆盖长文本、路径分隔、重叠图片标签、执行过程折叠、搜索展开、滚动定位、虚拟列表和 Markdown（格式化正文）渲染；前端类型检查通过。
- 使用固定随机序列生成 5000 组混合文本，对比新旧实现的完整图片标记、路径及原文位置，结果全部一致。
- 前端生产构建、翻译校验和差异检查通过。未进行 Electron 实际窗口验收。

定向回归命令：

```bash
npm run test -- web/src/features/history/history-inline-images.test.ts web/src/features/history/activity-groups.test.ts web/src/features/history/history-activity-disclosure.test.tsx web/src/features/history/virtualized-list.test.ts web/src/features/history/virtualized-list.react.test.tsx web/src/features/history/renderers/history-markdown.render.test.tsx
```
