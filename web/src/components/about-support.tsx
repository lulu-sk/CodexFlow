// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { PanelAlert } from "@/components/ui/panel-alert";
import { fetchRemoteAbout, LOCAL_DEFAULT_ABOUT, type AboutData, type DonateItem, checkForUpdate, type UpdateCheck } from "@/lib/about";
import { CANONICAL_DONATION_ITEMS } from "@/lib/donate";
import { sanitizeHtml } from "@/lib/sanitize";
import appIcon from "../../../build/icons/icon-128.png";

const TEXT_ONLY_DONATION_NAMES = new Set(["支付宝", "微信"]);
const PROJECT_HOMEPAGE_URL = "https://github.com/lulu-sk/CodexFlow";

type ContentProps = {
  preview?: boolean;
  onCheckUpdate?: (payload: { result: UpdateCheck }) => void;
};

/** 关于弹窗外壳只负责开关；内容在打开后才挂载，每次打开都会读取最新的远端信息。 */
export function AboutSupport({ open, onOpenChange, ...props }: ContentProps & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation("about");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-label={t("dialogTitle")} data-cf-dialog-enter-auto-confirm={false}
        className="cf-panel w-[560px] max-w-[calc(100vw-2rem)] overflow-hidden p-0">
        <AboutContent {...props} />
      </DialogContent>
    </Dialog>
  );
}

/** 展示应用身份、介绍、捐赠渠道、公告与隐私承诺。 */
function AboutContent(props: ContentProps) {
  const { t, i18n } = useTranslation("about");
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<AboutData>(LOCAL_DEFAULT_ABOUT);
  const [dataSource, setDataSource] = useState<'network' | 'cache' | 'local'>("local");
  const [version, setVersion] = useState<string>("");
  const [licensePath, setLicensePath] = useState<string>("");
  const [noticePath, setNoticePath] = useState<string>("");
  const [donateDialogOpen, setDonateDialogOpen] = useState(false);
  const [donateSelected, setDonateSelected] = useState<DonateItem | null>(null);
  const [homepageDialogOpen, setHomepageDialogOpen] = useState(false);
  const isImageOnly = donateSelected ? (TEXT_ONLY_DONATION_NAMES.has(donateSelected.name) && Boolean(donateSelected.image)) : false;
  const normalizedLanguage = useMemo(() => {
    const raw = String(i18n.language || "").toLowerCase();
    const base = raw.split("-")[0] || raw;
    return { raw, base };
  }, [i18n.language]);
  const resolveLocalizedText = useCallback(
    (locales?: Record<string, string>, fallback?: string) => {
      if (locales && typeof locales === "object") {
        if (normalizedLanguage.raw && locales[normalizedLanguage.raw]) return locales[normalizedLanguage.raw];
        if (normalizedLanguage.base && locales[normalizedLanguage.base]) return locales[normalizedLanguage.base];
        const first = Object.values(locales)[0];
        if (first) return first;
      }
      return fallback || "";
    },
    [normalizedLanguage]
  );

  const fallbackParagraphs = useMemo(() => {
    const paras = t("content.paragraphs", { returnObjects: true });
    return Array.isArray(paras) ? paras.filter((p) => typeof p === "string") as string[] : [];
  }, [t, normalizedLanguage.raw]);
  const formatDonateName = useCallback((item?: DonateItem | null) => {
    if (!item) return "";
    const localizedByRemote = resolveLocalizedText(item.nameLocales, item.name);
    if (localizedByRemote) return localizedByRemote;
    if (item.name === "支付宝") return t("donate.channels.alipay");
    if (item.name === "微信") return t("donate.channels.wechat");
    if (item.name === "PayPal.me") return t("donate.channels.paypal");
    return item.name;
  }, [resolveLocalizedText, t]);
  const selectedDonateName = useMemo(() => formatDonateName(donateSelected) || donateSelected?.name || "", [donateSelected, formatDonateName, normalizedLanguage.raw]);
  const donateDescription = t("donate.description");
  const showDonateDescription = donateDescription && donateDescription !== "donate.description";
  const resolvedRemoteHtml = useMemo(() => {
    const map = data.aboutHtmlLocales;
    const fallbackHtml = dataSource !== "local" ? String(data.aboutHtml || "").trim() : "";
    if (map && Object.keys(map).length > 0) {
      const preferred = resolveLocalizedText(map, undefined);
      if (preferred) return preferred;
      if (data.aboutHtmlLocale && map[data.aboutHtmlLocale]) return map[data.aboutHtmlLocale];
      return fallbackHtml;
    }
    return fallbackHtml;
  }, [data.aboutHtml, data.aboutHtmlLocale, data.aboutHtmlLocales, dataSource, resolveLocalizedText]);
  const sanitizedRemoteHtml = useMemo(() => sanitizeHtml(resolvedRemoteHtml), [resolvedRemoteHtml]);
  const shouldUseFallbackContent = !sanitizedRemoteHtml;
  // 默认展示固定三项：支付宝、微信、PayPal；核心渠道不可被远端覆盖
  const donateItems = data.donate && data.donate.length > 0 ? data.donate.slice(0, 6) : Array.from(CANONICAL_DONATION_ITEMS);
  // 支付宝、微信直接铺满二维码；其余渠道有链接时先确认再跳转
  const donateLink = donateSelected && !isImageOnly ? donateSelected.url : undefined;
  const donateImageAlt = t("donate.dialogImageAlt", { name: selectedDonateName || donateSelected?.name || "" });

  useEffect(() => {
    (async () => {
      try { setVersion(await window.host.app.getVersion()); } catch {}
      try { const p = await window.host.app.getPaths(); setLicensePath(String(p.licensePath || '')); setNoticePath(String(p.noticePath || '')); } catch {}
      try {
        setLoading(true);
        const res = await fetchRemoteAbout({ force: false });
        setData(res.data);
        setDataSource(res.from);
      } catch {
        setData(LOCAL_DEFAULT_ABOUT);
        setDataSource("local");
      } finally { setLoading(false); }
    })();
  }, []);

  return (
    <>
      <header className="flex items-center gap-3.5 px-5 py-4">
        <img src={appIcon} alt="" className="size-12 shrink-0 rounded-xl" />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <h2 className="text-[17px] font-semibold tracking-tight">CodexFlow</h2>
            {version ? <span className="cf-panel-note tabular-nums">v{version}</span> : null}
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
            <button type="button" className="cf-panel-link" onClick={async () => { try { if (licensePath) await window.host.utils.openPath(licensePath); } catch {} }}>
              {t("actions.openLicense")}
            </button>
            <button type="button" className="cf-panel-link" onClick={async () => { try { if (noticePath) await window.host.utils.openPath(noticePath); } catch {} }}>
              {t("actions.openNotice")}
            </button>
            <button type="button" className="cf-panel-link" onClick={() => { setHomepageDialogOpen(true); }}>
              {t("actions.openHomepage")}
            </button>
          </div>
        </div>
        <Button size="sm" variant="outline" className="shrink-0" disabled={loading || props.preview} onClick={async () => {
          try {
            const v = version || '';
            // 点击检查更新时顺便刷新 about 信息
            setLoading(true);
            const refresh = await fetchRemoteAbout({ force: true }).catch(() => null);
            if (refresh && refresh.data) { setData(refresh.data); setDataSource(refresh.from); }
            const res = await checkForUpdate(v, { force: true });
            props.onCheckUpdate?.({ result: res });
          } catch {} finally { setLoading(false); }
        }}>
          {loading ? t("actions.checking") : t("actions.check")}
        </Button>
      </header>

      <div className="cf-scroll-area max-h-[min(56vh,420px)] divide-y divide-[var(--cf-border)] overflow-y-auto border-t border-[var(--cf-border)] px-5">
        <section className="py-4">
          {shouldUseFallbackContent ? (
            <div className="cf-about-prose prose prose-sm max-w-none">
              <h2>{t("content.heading")}</h2>
              {fallbackParagraphs.map((p, idx) => (
                <p key={idx}>{p}</p>
              ))}
            </div>
          ) : (
            <div className="cf-about-prose prose prose-sm max-w-none" dangerouslySetInnerHTML={{ __html: sanitizedRemoteHtml }} />
          )}
        </section>

        <section className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4">
          <div className="min-w-0 flex-1 basis-56">
            <h3 className="cf-panel-heading">{t("donate.sectionTitle")}</h3>
            {showDonateDescription ? <p className="cf-panel-note mt-0.5">{donateDescription}</p> : null}
            {data.integrity?.donationSignatureValid === false ? (
              <p role="alert" className="mt-1 text-xs text-[var(--cf-red)]">{t("donate.signatureInvalid")}</p>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            {donateItems.map((d, idx) => (
              <Button key={idx} size="sm" variant="outline" onClick={(e) => { e.preventDefault(); setDonateSelected(d); setDonateDialogOpen(true); }}>
                {d.image && !TEXT_ONLY_DONATION_NAMES.has(d.name) ? <img src={d.image} alt="" className="mr-1.5 h-4 w-4" /> : null}
                {formatDonateName(d) || d.name}
              </Button>
            ))}
          </div>
        </section>

        {data.announces && data.announces.length > 0 && (
          <section className="py-4">
            <h3 className="cf-panel-heading">{t("announce.sectionTitle")}</h3>
            <ul className="cf-scroll-area mt-2 max-h-36 space-y-1.5 overflow-y-auto">
              {data.announces.map((a) => (
                <li key={a.id} className="flex items-baseline gap-2">
                  <span className="shrink-0 font-mono text-xs text-[var(--cf-text-muted)]">{a.id}</span>
                  <span className="min-w-0 text-[var(--cf-panel-secondary)]">{resolveLocalizedText(a.textLocales, a.text)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <footer className="cf-panel-bar cf-panel-note flex items-start gap-2 px-5 py-3">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <p>{t("privacy")}</p>
      </footer>

      <PanelAlert open={homepageDialogOpen} onOpenChange={setHomepageDialogOpen}
        title={t("actions.openHomepage")} message={t("homepage.dialogOpenLinkHint")}>
        <Button variant="outline" data-cf-dialog-cancel="true" onClick={() => { setHomepageDialogOpen(false); }}>
          {t("common:cancel")}
        </Button>
        <Button data-cf-dialog-primary="true" onClick={async () => {
          try {
            await window.host.utils.openExternalUrl(PROJECT_HOMEPAGE_URL);
          } catch {} finally {
            setHomepageDialogOpen(false);
          }
        }}>
          {t("homepage.dialogOpenLink")}
        </Button>
      </PanelAlert>

      <PanelAlert open={donateDialogOpen && !!donateLink} onOpenChange={setDonateDialogOpen}
        title={selectedDonateName || t("donate.dialogTitle")} message={t("donate.dialogOpenLinkHint")}>
        <Button variant="outline" data-cf-dialog-cancel="true" onClick={() => { setDonateDialogOpen(false); }}>
          {t("common:cancel")}
        </Button>
        <Button data-cf-dialog-primary="true" onClick={() => {
          try { window.host.utils.openExternalUrl(String(donateLink)); } catch {}
          setDonateDialogOpen(false);
        }}>
          {t("donate.dialogOpenLink")}
        </Button>
      </PanelAlert>

      {/* 捐赠二维码 */}
      <Dialog open={donateDialogOpen && !donateLink} onOpenChange={setDonateDialogOpen}>
        <DialogContent className="cf-panel w-[340px] max-w-[calc(100vw-2rem)] overflow-hidden p-0">
          {donateSelected ? (
            isImageOnly ? (
              <img src={donateSelected.image} alt={donateImageAlt} className="block h-auto w-full object-contain" />
            ) : (
              <div className="space-y-3 px-5 py-4">
                <DialogTitle className="cf-panel-heading">{selectedDonateName || t("donate.dialogTitle")}</DialogTitle>
                {donateSelected.image ? (
                  <img src={donateSelected.image} alt={donateImageAlt} className="mx-auto h-72 w-72 object-contain" />
                ) : (
                  <div className="mx-auto flex h-48 w-48 items-center justify-center rounded-lg bg-[var(--cf-panel-field)] text-[var(--cf-panel-secondary)]">{t("donate.defaultPlaceholder")}</div>
                )}
              </div>
            )
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

export default AboutSupport;
