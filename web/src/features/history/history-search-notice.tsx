// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { useTranslation } from "react-i18next";
import type { SessionSearchProgress, SessionSearchStatus } from "../../../../electron/historySessionSearch";

/** 摘要与正文并行查询时，共用一条加载提示，正文故障仍单独提示。 */
export function HistorySearchNotice({ summarySearching, summaryPending, bodyStatus, bodyProgress }: {
  summarySearching: boolean;
  summaryPending: boolean;
  bodyStatus: SessionSearchStatus | "pending";
  bodyProgress?: SessionSearchProgress;
}) {
  const { t } = useTranslation("history");
  const bodyIndexing = bodyStatus === "indexing";
  const loadingKey = bodyIndexing ? "searchContentStatus.indexing"
    : summaryPending ? "searchSummaryPending"
    : summarySearching ? "searchPending"
    : bodyStatus === "pending" ? "searchContentStatus.pending" : undefined;
  const bodyWarning = bodyStatus === "unavailable" || bodyStatus === "partial" || bodyStatus === "lowDisk";

  return <>
    {bodyIndexing && bodyProgress ? (
      <div>{bodyProgress.initial
        ? t("searchContentProgress", bodyProgress)
        : t(bodyProgress.upgrading ? "searchContentUpgrading" : "searchContentUpdating",
          { remaining: bodyProgress.total - bodyProgress.processed })}</div>
    ) : loadingKey ? <div>{t(loadingKey)}</div> : null}
    {bodyWarning ? <div>{t(`searchContentStatus.${bodyStatus}`)}</div> : null}
  </>;
}
