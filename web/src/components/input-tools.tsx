// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { AppWindow, ArrowLeft, AtSign, BookOpen, ChartPie, Check, ChevronRight, CornerDownLeft, Crosshair, FilePlus2, Files, FolderPlus, GitBranch, History, Layers, Map, Minimize2, Plus, Slash, SlidersHorizontal, Unplug, X } from "lucide-react";
import { Button } from "./ui/button";
import { applicationInfo, applicationRow, inputResources, rankInputRows, type InputPage, type InputPath, type InputRow } from "./input-resources";
import { InputApplications } from "./input-applications";
import { inputTrigger, insertInputSkill, sessionCommands } from "@/lib/providers/input-actions";
import { codexSkillMatches } from "@/lib/providers/codex-skill-search";
import { isBuiltInAgentProviderId } from "@/lib/providers/ids";
import type { HistorySummary } from "@/types/host";
import "./input-tools.css";

type Mode = ReturnType<typeof import("@/lib/providers/model-terminal").readPlanMode>;
export type InputSession = {
  readPlan?: () => Mode;
  onSessionCommand?: (command: string, from?: Mode) => Promise<boolean>;
};
type Props = {
  input: React.RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  provider: string; root?: string; wsl: boolean; distro?: string; busy?: boolean;
  readPlan?: InputSession["readPlan"];
  send: NonNullable<InputSession["onSessionCommand"]>;
  insert(draft: string, caret: number, resource?: InputPath): void;
  attach(paths: string[]): Promise<void>;
};

/** 加号和行内触发共用候选；命令独立投递，其他内容只修改草稿。 */
export function InputTools({ input, provider, root, wsl, distro, busy, readPlan, send, insert, attach }: Props) {
  const { t, i18n } = useTranslation("terminal", { keyPrefix: "inputTools" });
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const origin = useRef({ start: 0, end: 0, typed: false, directory: false, query: "", draft: "" });
  const [stack, setStack] = useState<InputPage[]>([]);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [resources, setResources] = useState<InputRow[]>([]);
  const windowRequest = useRef<Promise<InputRow[] | null>>();
  const [picked, setPicked] = useState<InputRow>();
  const [picking, setPicking] = useState(false);
  const drag = useRef<{ x: number; y: number; started: boolean }>();
  // 拾取到的新窗口立即排在首位，列表稍后返回也不覆盖它，保留同进程的其他窗口。
  const items = React.useMemo(() => {
    if (!picked?.application) return resources;
    const { handle, pid } = picked.application;
    return [picked, ...resources.filter(({ application: app }) => app?.handle ? app.handle !== handle : app?.pid !== pid)];
  }, [resources, picked]);
  const [selected, setSelected] = useState<InputRow[]>([]);
  const [session, setSession] = useState<HistorySummary>();
  const [notice, setNotice] = useState("");
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(false);
  const page = stack.at(-1);
  /** 取消时保留筛选和草稿，迟到的结果不再修改菜单。 */
  function cancelPick() {
    if (drag.current?.started) window.host.utils.cancelInputWindowPick();
    drag.current = undefined;
    setPicking(false);
  }
  useEffect(() => {
    if (page !== "windows") return;
    window.addEventListener("blur", cancelPick);
    return () => { window.removeEventListener("blur", cancelPick); cancelPick(); };
  }, [page]);
  /** 越过拖动阈值才启动一次原生拾取，移动过程不向主进程逐帧发送坐标。 */
  async function movePicker(e: React.PointerEvent) {
    const current = drag.current;
    if (!current) return;
    if (e.buttons & 2) return cancelPick();
    if (current.started || !(e.buttons & 1) || Math.max(Math.abs(e.clientX - current.x), Math.abs(e.clientY - current.y)) < 4) return;
    current.started = true;
    setPicking(true); setNotice("");
    try {
      const result = await window.host.utils.pickInputWindow();
      if (current !== drag.current) return;
      if (!result.ok) return setNotice(t("failed"));
      if (!result.item) return;
      setPicked(applicationRow(result.item));
      setIndex(0); setQuery(""); setNotice("");
      search.current?.focus();
    } catch { if (current === drag.current) setNotice(t("failed")); }
    finally {
      if (current === drag.current) { drag.current = undefined; setPicking(false); }
    }
  }
  const [mode, setMode] = useState<Mode>();
  useLayoutEffect(() => {
    if (page !== "actions" || busy || !readPlan) return setMode(undefined);
    // 只在会话菜单显示时跟踪用户在终端中的手动切换。
    const refresh = () => setMode(readPlan());
    refresh();
    const timer = setInterval(refresh, 350);
    return () => clearInterval(timer);
  }, [page, busy, readPlan]);
  const compact = page === "add";
  const inline = origin.current.typed && stack.length === 1;
  const directory = origin.current.directory;
  const q = query.trim().toLowerCase();
  const engine = isBuiltInAgentProviderId(provider);
  const commands = engine ? sessionCommands(provider) : undefined;
  const disabled = !engine ? t("unavailable") : busy ? t("busy") : undefined;
  const manage: InputRow = { name: t("manage"), icon: SlidersHorizontal, command: commands?.manage, disabled };
  const actions: InputRow[] = [
    { name: t("plan"), icon: Map, command: commands?.plan, disabled: disabled || (!mode ? t("planUnknown") : undefined) },
    { name: t(provider === "gemini" ? "stats" : provider === "codex" ? "status" : "context"), icon: ChartPie, command: commands?.status, disabled },
    { name: t("compact"), icon: Minimize2, command: commands?.compact, disabled },
    { name: t("mcp"), icon: Unplug, command: commands?.mcp, disabled }, manage,
  ];
  let rows: InputRow[] = items;
  if (compact) rows = [
    { name: t("filesPick"), icon: FilePlus2, pick: "files" }, { name: t("folderPick"), icon: FolderPlus, pick: "folder" },
    { name: t("windows"), icon: AppWindow, to: "windows" }, { name: t("ref"), icon: AtSign, to: "ref", hint: "@" },
    { name: t("skills"), icon: Layers, to: "skills", hint: "$", disabled: !engine ? t("unavailable") : undefined },
    { name: t("actions"), icon: Slash, to: "actions", hint: "/", disabled: !engine ? t("unavailable") : undefined },
  ];
  if (page === "ref" && !q) rows = [
    { name: t("files"), icon: Files, to: "files", hint: "@/" }, { name: t("rules"), icon: BookOpen, to: "rules" },
    { name: t("history"), icon: History, to: "history" }, { name: t("projects"), icon: GitBranch, to: "projects" },
  ];
  if (page === "actions" && !q) rows = [...actions, { name: t("allSkills"), icon: Layers, to: "skills", hint: "$" }];
  if (page === "skills") rows = loading ? [] : [...items, manage];
  const remote = page === "files" || page === "rules" || page === "ref" || page === "history";
  const codexSkills = inline && page === "skills" && provider === "codex";
  const matches = React.useMemo(() => {
    if (codexSkills) return codexSkillMatches(items, query);
    if (query.trim() && (page === "projects" || page === "windows" || page === "actions")) return rankInputRows(items, query);
    return null;
  }, [codexSkills, page, items, query]);
  // 命令排在技能前，保持对象引用以便识别计划开关。
  if (matches) rows = page === "actions" ? [...rankInputRows(actions, query), ...matches] : matches;
  else if (!remote && q) rows = rows.filter(row => (row.searchText ?? [row.name, row.description, row.command, row.hint].join(" ").toLowerCase()).includes(q));
  const lookup = remote ? query : "";
  const needsData = !!page && !compact && (page !== "ref" && page !== "actions" || !!q);
  const visible = !!page && !(inline && q && !rows.length && (page === "actions" || codexSkills) && !loading && !notice);
  const skillList = page === "skills" || (page === "actions" && rows.some(row => row.skill));
  // 列表末尾的管理入口不计入技能数。
  const matchingSkills = rows.at(-1) === manage ? rows.length - 1 : rows.length;
  const currentApp = page === "windows" ? rows[index]?.application : undefined;

  /** 用户按下菜单项时就开始读，松手打开面板后复用这一次结果。 */
  function requestWindows() {
    return windowRequest.current ??= inputResources("windows", "", provider).catch(() => null);
  }

  useEffect(() => {
    setResources([]);
    setLoading(!!needsData);
    if (!page || !needsData) return;
    let active = true;
    if (page === "windows") {
      void requestWindows().then(result => {
        if (!active) return;
        if (result) setResources(result);
        else setNotice(t("failed"));
        setLoading(false);
      });
      return () => { active = false; };
    }
    const timer = setTimeout(() => {
      inputResources(page, lookup, provider, root, wsl, distro, directory, session)
        .then(result => { if (active) setResources(result); })
        .catch(() => { if (active) setNotice(t("failed")); })
        .finally(() => { if (active) setLoading(false); });
    }, !lookup ? 0 : page === "ref" || page === "files" ? 60 : 120);
    return () => { active = false; clearTimeout(timer); };
  }, [page, lookup, needsData, provider, root, wsl, distro, directory, session, i18n.language]);

  /** 切换层级时重置选中项和错误提示。 */
  function navigate(next: InputPage[], value = "") {
    if (next.at(-1) === "windows") setLoading(true);
    else windowRequest.current = undefined;
    setPicked(undefined);
    setStack(next); setQuery(value); setIndex(0); setNotice(""); setSelected([]);
    if (next.at(-1) !== page || remote) setResources([]);
    if (!next.length) setSession(undefined);
  }
  /** 关闭后恢复输入焦点，不抢走外部点击。 */
  function close(focus = true) {
    navigate([]);
    if (focus) input.current?.focus();
  }
  /** 返回手输的首层时还原原查询。 */
  function back() {
    if (stack.length < 2) close();
    else navigate(stack.slice(0, -1), stack.length === 2 ? origin.current.query : "");
  }
  /** 只替换触发词或选区，异步返回时不覆盖已修改的草稿。 */
  function commit(text = "", resource?: InputPath, skill?: string) {
    const { start, end, draft } = origin.current;
    if (input.current?.value !== draft) return close(false);
    const before = draft.slice(0, start), after = draft.slice(end);
    const next = skill ? insertInputSkill(provider, skill, before, after) : { draft: before + text + after, caret: start + text.length };
    if (!next) return setNotice(t("conflict"));
    insert(next.draft, next.caret, resource);
    close();
  }
  /** 一次选择只执行一个动作，发送失败保留原文。 */
  async function choose(row?: InputRow) {
    if (!row || row.disabled || sending) return;
    if (row.to) {
      setSession(row.session); navigate([...stack, row.to]); return;
    }
    if (page === "excerpt") {
      setSelected(prev => prev.includes(row) ? prev.filter(item => item !== row) : [...prev, row]); return;
    }
    if (row.command) {
      setSending(true);
      const current = origin.current;
      const sent = await (row === actions[0] ? send(row.command, mode) : send(row.command)).catch(() => false);
      setSending(false);
      if (current !== origin.current) return;
      if (!sent) return setNotice(t("blocked"));
      if (origin.current.typed) commit(); else close();
      return;
    }
    if (row.pick) {
      try {
        const options = { defaultPath: root, multiSelections: true };
        const result = row.pick === "files" ? await window.host.utils.chooseFiles(options) : await window.host.utils.chooseFolder(options);
        if (result.canceled) return close();
        if (!result.ok) throw Error();
        await attach(result.paths || []); close();
      } catch { setNotice(t("failed")); }
      return;
    }
    commit(row.application ? applicationInfo(row.application) + "\n" : row.text, row.resource, row.skill);
  }

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    /** 中文输入法完成后才匹配触发词。 */
    function track(event: Event) {
      if (!el || (event as InputEvent).isComposing || sending) return;
      const end = el.selectionStart ?? 0;
      const token = inputTrigger(el.value.slice(0, end), provider);
      if (!token || (!isBuiltInAgentProviderId(provider) && ["skills", "actions"].includes(token.page))) {
        if (page) close(false);
        return;
      }
      origin.current = { ...token, typed: true, draft: el.value };
      navigate([token.page], token.query);
    }
    el.addEventListener("input", track); el.addEventListener("compositionend", track);
    return () => { el.removeEventListener("input", track); el.removeEventListener("compositionend", track); };
  }, [input, provider, sending, page]);

  /** 筛选或在单双行之间切换后，选中项也要留在视野内。 */
  function revealSelection() {
    if (page === "windows") return;
    panel.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }
  useLayoutEffect(() => {
    if (!visible) return;
    const editor = skillList ? input.current?.closest<HTMLElement>("[data-path-chips-input]") : null;
    /** 技能列表对齐输入框，普通模式避开草稿，全屏模式仍从加号向上展开。 */
    function align() {
      const el = panel.current, anchor = button.current?.getBoundingClientRect();
      if (!el || !anchor) return;
      const frame = editor?.getBoundingClientRect();
      const width = Math.min(skillList ? 760 : compact ? 284 : page === "windows" ? 460 : 414, frame?.width || innerWidth, innerWidth - 24);
      const top = frame && editor?.dataset.stableLayout === "true" ? frame.top : anchor.top;
      Object.assign(el.style, { width: width + "px", left: Math.max(12, Math.min(frame?.left ?? anchor.left, innerWidth - width - 12)) + "px",
        bottom: innerHeight - top + 6 + "px", maxHeight: Math.max(100, top - 18) + "px" });
      if (skillList) revealSelection();
    }
    align(); window.addEventListener("resize", align);
    const observer = editor && typeof ResizeObserver !== "undefined" ? new ResizeObserver(align) : null;
    if (editor) observer?.observe(editor);
    if (inline) input.current?.focus();
    else (search.current || panel.current)?.focus();
    return () => { observer?.disconnect(); window.removeEventListener("resize", align); };
  }, [page, compact, inline, visible, input, skillList]);
  useEffect(revealSelection, [index, query]);
  useEffect(() => {
    if (!visible) return;
    /** 不截获输入法、提交组合键和未知命令。 */
    function key(e: KeyboardEvent) {
      if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.target !== input.current && !panel.current?.contains(e.target as Node)) return;
      if (drag.current) {
        if (e.key === "Escape") cancelPick();
        else if (e.key !== "Enter") return;
      }
      else if (e.key === "Escape") back();
      else if (e.key === "Enter" && (rows[index] || loading) && (e.target as HTMLElement).tagName !== "BUTTON") {
        if (!e.repeat) void choose(rows[index]);
      }
      else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && rows.length) setIndex((index + (e.key === "ArrowUp" ? -1 : 1) + rows.length) % rows.length);
      else { if (inline && ["ArrowLeft", "ArrowRight", "Home", "End", "Tab"].includes(e.key)) close(false); return; }
      e.preventDefault(); e.stopPropagation();
    }
    /** 点击编辑区重新定位时也要丢弃旧选区。 */
    function outside(e: Event) {
      if (sending && (e.target as Element).closest?.("[data-cf-dialog-root]")) return;
      if (!panel.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) close(false);
    }
    window.addEventListener("keydown", key, true); window.addEventListener("pointerdown", outside, true);
    return () => { window.removeEventListener("keydown", key, true); window.removeEventListener("pointerdown", outside, true); };
  });

  return <>
    <Button ref={button} type="button" size="icon" variant="secondary" title={t("add")} aria-label={t("add")} aria-expanded={visible}
      className="absolute bottom-2 left-2 z-[2] h-8 w-8 rounded-full shadow-sm" onClick={() => {
        const el = input.current;
        if (!el || visible) return close();
        origin.current = { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0, typed: false, directory: false, query: "", draft: el.value };
        navigate(["add"]);
      }}><Plus size={16}/></Button>
    {visible && page && createPortal(<div role="dialog" aria-label={t(page)} ref={panel} tabIndex={-1} style={sending ? { zIndex: 49 } : undefined}
      className={"fixed z-[100000] flex flex-col overflow-hidden rounded-2xl border border-neutral-500/25 bg-[var(--cf-surface-solid)] p-1.5 text-[13px] text-[var(--cf-text-primary)] shadow-xl outline-none" + (skillList ? " cf-skill-menu" : "")}>
      {!compact && <header className="mb-1 flex items-center gap-2 border-b border-neutral-500/20 px-2 py-2">
        {stack.length > 1 && <button type="button" aria-label={t("back")} onClick={back}><ArrowLeft size={16}/></button>}
        {inline || page === "excerpt" ? <strong className="truncate">{session?.title || t(page)}</strong> :
          <input ref={search} aria-label={t(page)} placeholder={t(page === "windows" ? "windowSearch" : page)} className="min-w-0 flex-1 text-ellipsis bg-transparent outline-none" value={query}
            {...page === "windows" && { role: "combobox", "aria-expanded": true, "aria-controls": id, "aria-activedescendant": rows[index] ? id + index : undefined }}
            onChange={e => { setQuery(e.target.value); setIndex(0); setNotice(""); }}/>}
        {page === "skills" && !loading && items.length > 0 && <small className="rounded-full bg-neutral-500/10 px-1.5 tabular-nums text-[var(--cf-text-secondary)]">
          {q && matchingSkills + " / "}{codexSkills ? items.filter(item => !item.disabled).length : items.length}
        </small>}
        {page === "windows" ? <button type="button" aria-label={t("pickWindow")} title={t("pickHint")} aria-busy={picking}
          className="flex h-7 shrink-0 cursor-grab touch-none select-none items-center gap-1.5 rounded-lg px-2 text-xs text-[var(--cf-panel-secondary)] transition-colors hover:bg-[var(--cf-surface-hover)] hover:text-[var(--cf-text-primary)] aria-busy:cursor-crosshair aria-busy:bg-[var(--cf-accent-light)] aria-busy:text-[var(--cf-panel-selected)]"
          onPointerDown={e => {
            if (e.button !== 0 || drag.current) return;
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX, y: e.clientY, started: false };
          }} onPointerMove={movePicker} onPointerCancel={cancelPick}
          onPointerUp={() => {
            if (drag.current && !drag.current.started) { drag.current = undefined; setNotice(t("pickHint")); }
          }}
          onLostPointerCapture={e => { if (e.buttons || !drag.current?.started) cancelPick(); }}
          onContextMenu={e => { e.preventDefault(); cancelPick(); }} onClick={e => { if (!e.detail) setNotice(t("pickHint")); }}>
          <Crosshair size={15} strokeWidth={1.75}/>{t("pickDrag")}
        </button> : <small className="ml-auto">{engine ? i18n.t(`providers:items.${provider}`) : provider}</small>}
        <button type="button" aria-label={t("close")} onClick={() => close()}><X size={15}/></button>
      </header>}
      {page === "windows" ? <InputApplications id={id} rows={rows} index={index} label={t(page)} choose={choose}
        status={picking ? t("picking") : notice || (!rows.length ? t(loading ? "loadingWindows" : "empty") : "")}/> :
      <div role="listbox" aria-label={t(page)} aria-multiselectable={page === "excerpt"}
        className={"min-h-0 overflow-y-auto " + (skillList ? "cf-skill-list overscroll-contain" : "max-h-[340px]")}>
        {rows.map((row, i) => <React.Fragment key={i}>
          {compact && i === 3 && <div className="mx-2 my-1 border-t border-neutral-500/20"/>}
          <button type="button" role="option" id={id + i} aria-disabled={!!row.disabled || sending} aria-selected={index === i}
            aria-checked={row === actions[0] && mode ? mode === "plan" : page === "excerpt" ? selected.includes(row) : undefined}
            title={row.skill ? [row.skill, row.hint, row.disabled, row.description || row.shortDescription].filter(Boolean).join("\n") : row.disabled || row.description || row.name}
            className={"flex w-full items-center gap-2.5 rounded-[10px] px-2.5 text-left aria-disabled:opacity-55 " +
              (row.skill ? "py-1.5 leading-5 aria-selected:bg-[var(--cf-accent-light)]" : "py-2 aria-selected:bg-neutral-500/15")}
            tabIndex={-1} onPointerMove={() => setIndex(i)} onMouseDown={e => e.preventDefault()}
            onPointerDown={row.to === "windows" ? e => { if (e.button === 0) void requestWindows(); } : undefined}
            onPointerCancel={row.to === "windows" ? () => { windowRequest.current = undefined; } : undefined}
            onClick={() => void choose(row)}>
            {row.skill ? <span className="w-4 shrink-0 text-center font-mono text-[var(--cf-text-secondary)]">{row.skill[0]}</span> :
              <row.icon size={16} className="shrink-0 text-[var(--cf-text-secondary)]"/>}
            <span className={row.skill ? "cf-skill-details" : "min-w-0 flex-1"}><span className="block truncate">{row.name}</span>
              {(row.disabled || row.shortDescription || row.description) && <small className={"block text-[var(--cf-text-secondary)] " + (page === "excerpt" ? "whitespace-pre-wrap break-words" : "truncate")}>{row.disabled || row.shortDescription || row.description}</small>}
            </span>
            {row === actions[0] ? mode && <small className="flex items-center gap-2">
              {t(mode === "plan" ? "planOn" : "planOff")}
              <span aria-hidden className={"flex h-4 w-7 rounded-full p-0.5 " + (mode === "plan" ? "justify-end bg-blue-600" : "bg-neutral-500")}><span className="size-3 rounded-full bg-white"/></span>
            </small> : <small className={"max-w-[38%] truncate text-[var(--cf-text-secondary)]" + (row.skill ? " text-xs" : "")}>{row.command || row.hint}</small>}
            {row.to && <ChevronRight size={14}/>}{selected.includes(row) && <Check size={15}/>}
          </button>
        </React.Fragment>)}
      </div>}
      {page !== "windows" && (sending || notice || !rows.length) && <div role="status" className="p-2 text-xs">{sending ? t("sending") : notice || t(loading ? "loading" : "empty")}</div>}
      {page === "windows" ? <footer className="mt-1 flex shrink-0 items-center justify-between gap-2 border-t border-[var(--cf-border)] px-2 pb-0.5 pt-2 text-xs text-[var(--cf-panel-secondary)]">
        <span role="status" className="flex min-w-0 items-center gap-1.5">
          {currentApp && rows[index] === picked ? <><Check size={15} className="shrink-0 text-[var(--cf-panel-selected)]"/>
            <span className="truncate">{t("pickedWindow", { app: currentApp.app, pid: String(currentApp.pid) })}</span></> : t("windowKeys")}
        </span>
        <Button type="button" size="xs" className="gap-1.5 rounded-lg px-3 text-[13px] shadow-none transition-colors" disabled={!currentApp || picking}
          title={rows[index]?.name} onClick={() => void choose(rows[index])}>{t("attachWindow")}<CornerDownLeft aria-hidden size={14}/></Button>
      </footer> : !compact && <footer className="mt-1 flex items-center justify-between border-t border-neutral-500/20 px-2 pt-1.5 text-xs text-[var(--cf-text-secondary)]">
        {t("keys")}{page === "excerpt" && <Button type="button" size="sm" disabled={!selected.length} onClick={() =>
          commit("「" + session?.providerId + " · " + session?.title + "」\n" + rows.filter(row => selected.includes(row)).map(row => row.name + " · " + row.text).join("\n") + "\n")}>{t("insert", { count: selected.length })}</Button>}
      </footer>}
    </div>, document.body)}
  </>;
}
