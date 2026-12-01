import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatBytes } from "@/lib/utils";
import type { DetailCacheClear, DetailCacheInfo } from "../../../../electron/history-detail/contracts";

/** 显示当前配置的派生缓存，后台完成延迟回收后自动刷新。 */
export function HistoryCacheCard() {
  const { t } = useTranslation("settings");
  const [info, setInfo] = useState<DetailCacheInfo>();
  const [result, setResult] = useState<DetailCacheClear>();
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const api = window.host?.history;

  useEffect(() => {
    if (!api?.detailCacheInfo) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let generation = 0;
    /** 只用最后一次统计刷新界面。 */
    const refresh = async () => {
      const request = ++generation;
      try {
        const reply = await api.detailCacheInfo();
        if (active && request === generation) {
          if (reply.ok) setInfo(reply.value);
          else setFailed(true);
        }
      } catch { if (active && request === generation) setFailed(true); }
    };
    void refresh();
    const unsubscribe = api.onDetailCacheChanged?.(() => { clearTimeout(timer); timer = setTimeout(refresh, 250); });
    return () => { active = false; clearTimeout(timer); unsubscribe?.(); };
  }, [api]);

  /** 主进程清理指定范围，并报告实际释放量和仍被使用的空间。 */
  async function clear() {
    setWorking(true); setFailed(false); setResult(undefined);
    try {
      const reply = await api.detailCacheClear();
      if (reply.ok) setResult(reply.value);
      else setFailed(true);
      const current = await api.detailCacheInfo();
      if (current.ok) setInfo(current.value); else setFailed(true);
    } catch { setFailed(true); }
    finally { setWorking(false); }
  }

  return <Card>
    <CardHeader><CardTitle>{t("historyCache.title")}</CardTitle></CardHeader>
    <CardContent className="space-y-3">
      <p className="text-sm text-[var(--cf-text-secondary)]">{t("historyCache.description")}</p>
      {info && <div className="space-y-1 text-sm">
        <div>{t("historyCache.usage", { size: formatBytes(info.bytes) })}</div>
        {info.legacyBytes > 0 && <div>{t("historyCache.legacy", { size: formatBytes(info.legacyBytes) })}</div>}
        <div className="break-all font-mono text-xs select-all">{info.path}</div>
      </div>}
      <Button variant="outline" size="sm" onClick={clear} disabled={working || !api?.detailCacheClear}>
        {t(working ? "historyCache.cleaning" : "historyCache.clean")}
      </Button>
      {result && <div role="status" className="space-y-1 text-sm">
        <div>{t("historyCache.released", { size: formatBytes(result.releasedBytes) })}</div>
        {result.inUseBytes > 0 && <div>{info?.retiringBytes === 0 ? t("historyCache.finished") : t("historyCache.inUse", { size: formatBytes(info?.retiringBytes ?? result.inUseBytes) })}</div>}
      </div>}
      {(failed || info?.failed || result?.failed) && <p role="alert" className="text-sm text-red-600 dark:text-[var(--cf-red)]">{t("historyCache.failed")}</p>}
    </CardContent>
  </Card>;
}
