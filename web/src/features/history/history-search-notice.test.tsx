// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import i18next from "i18next";
import ICU from "i18next-icu";
import { I18nextProvider } from "react-i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import history from "@/locales/zh/history.json";
import { HistorySearchNotice } from "./history-search-notice";

it("两路查询只显示一条加载提示，正文进度随批次更新并在结束时收起", async () => {
  const language = i18next.createInstance();
  await language.use(ICU).init({ lng: "zh", resources: { zh: { history } } });

  /** 通过真实翻译和组件渲染验证加载提示。 */
  const render = (props: React.ComponentProps<typeof HistorySearchNotice>) =>
    renderToStaticMarkup(<I18nextProvider i18n={language}><HistorySearchNotice {...props} /></I18nextProvider>);

  expect(render({ summarySearching: true, summaryPending: false, bodyStatus: "pending" }))
    .toBe(`<div>${history.searchPending}</div>`);
  const pending = { summarySearching: false, summaryPending: true };
  const indexing = render({ ...pending, bodyStatus: "indexing", bodyProgress: { processed: 12, total: 40 } });
  expect(indexing).toContain("后台还在更新 28 个会话");
  expect(indexing).not.toContain("<progress");
  expect(indexing).not.toContain(history.searchSummaryPending);
  expect(render({ ...pending, bodyStatus: "indexing", bodyProgress: { processed: 31, total: 50, upgrading: true } }))
    .toContain("正在升级正文索引，还剩 19 个会话");
  expect(render({ ...pending, bodyStatus: "indexing", bodyProgress: { processed: 0, total: 50, initial: true } }))
    .toContain("已完成 0 / 50");
  expect(render({ ...pending, bodyStatus: "ready" })).toBe(`<div>${history.searchSummaryPending}</div>`);
  expect(render({ ...pending, summaryPending: false, bodyStatus: "ready" })).toBe("");
  expect(render({ ...pending, summaryPending: false, bodyStatus: "lowDisk" }))
    .toBe(`<div>${history.searchContentStatus.lowDisk}</div>`);
});
