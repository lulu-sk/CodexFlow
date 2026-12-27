// SPDX-License-Identifier: Apache-2.0
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import type { ProviderEnv } from "@/types/host";
import { isBuiltInSessionProviderId } from "@/lib/providers/builtins";
import { areProviderEnvironmentsEqual } from "@/lib/providers/environment";
import { getNonYoloStartupCmd } from "@/lib/providers/yolo";
import type { ResolvedProvider } from "@/lib/providers/resolve";
import { installPlan, isInstallDistro, type EngineId, type InstallError, type InstallItem, type InstallProgress, type InstallRequest, type InstallResult, type Inventory } from "../../../../electron/providers/installPlan";

export type AccountInstallStatus = "present" | "missing" | "distroMissing" | "unknown";
type AccountTarget = {
  id: EngineId; container: HTMLElement; openProxy: () => void;
  setNative: (native: boolean) => void;
  update: (status: AccountInstallStatus) => void;
};
export type InstallGate = {
  (id: string, anchor?: HTMLElement, admin?: boolean): boolean | Promise<boolean>;
  watchAccount: (target: AccountTarget) => () => void;
};
export type InstallOptions = {
  gate: MutableRefObject<InstallGate | null>;
  useEnvironment: (id: EngineId, env: Required<ProviderEnv>) => void;
  newAgent: (id: EngineId, admin: boolean) => void;
  openProxy: () => void;
  proxy: "custom" | "system" | "direct";
};
// 空字符串是本机，null 表示已选择 WSL，但还没有确定发行版。
type Card = { id: EngineId; anchor?: HTMLElement; distro: string | null; admin: boolean; done?: boolean; pwsh?: boolean; account?: AccountTarget };
type Job = {
  id: EngineId; inventory: Inventory; request: InstallRequest; items: InstallItem[]; admin: boolean;
  progress?: InstallProgress; error?: InstallError;
};

/** 同一引擎可能安装在不同目标，只有对应的任务能接管卡片和重试。 */
function matchesTarget(job: Job | undefined, id: string, distro: string | null) {
  return job?.id === id && job.inventory.distro.toLowerCase() === distro?.toLowerCase();
}

/** 按实际执行的步骤计算总进度，不计入已安装或已关闭的依赖。 */
export function jobProgress(job: Job): number {
  if (!job.progress || !job.items.length) return 0;
  return Math.round((Math.max(0, job.items.indexOf(job.progress.item)) * 100 + job.progress.progress) / job.items.length);
}

/** 仅接管直接调用内置命令的引擎，保留自定义脚本和路径的启动行为。 */
function supported(id: string, providers: ResolvedProvider[]): id is EngineId {
  if (!isBuiltInSessionProviderId(id)) return false;
  const cmd = providers.find(p => p.id === id)?.startupCmd.split(/\s+/)[0];
  return cmd === getNonYoloStartupCmd(id);
}

/** 两个入口共用安装状态。浮层关闭时保留正在执行的任务和失败日志。 */
export function useEngineInstall(providers: ResolvedProvider[], envs: Record<string, ProviderEnv> | undefined, control?: InstallOptions | Pick<InstallOptions, "gate" | "proxy">) {
  const options = control && "newAgent" in control ? control : undefined;
  const api = control && typeof window.host?.providers?.inspectInstall === "function" ? window.host.providers : undefined;
  const [checks, setChecks] = useState<Record<string, InstallResult>>({});
  const [distros, setDistros] = useState<string[] | null>([]);
  const [card, setCard] = useState<Card>();
  const [job, setJob] = useState<Job>();
  const [ready, setReady] = useState<Card>();
  const [off, setOff] = useState<InstallItem[]>([]);
  const [checking, setChecking] = useState(false);
  const anchors = useRef(new Map<string, HTMLElement>());
  const pending = useRef(new Map<string, Promise<InstallResult>>());
  const account = useRef<AccountTarget>();
  const sequence = useRef(0);
  const latestEnvs = useRef(envs);
  useLayoutEffect(() => { latestEnvs.current = envs; }, [envs]);
  const host = checks[""]?.ok ? checks[""].inventory : undefined;
  const busy = !!job && !job.error;
  const cardJob = card && matchesTarget(job, card.id, card.distro) ? job : undefined;

  /** 同一环境共用一次探测，旧请求不可覆盖安装后的结果。 */
  function inspect(distro: string): Promise<InstallResult> {
    const existing = pending.current.get(distro);
    if (existing) return existing;
    const next = api!.inspectInstall(distro).catch((): InstallResult => ({ ok: false, error: "probe" })).then(result => {
      if (pending.current.get(distro) === next) {
        pending.current.delete(distro);
        setChecks(prev => ({ ...prev, [distro]: result }));
      }
      return result;
    });
    pending.current.set(distro, next);
    return next;
  }

  /** 仅读注册表。原来的发行版找不到时，保留选择权，不猜测替代环境。 */
  async function listDistros() {
    const result = await window.host.wsl?.listDistros().catch(() => undefined);
    return result?.ok ? result.distros.filter(isInstallDistro) : null;
  }

  useEffect(() => {
    if (!api) return;
    // 分离窗口没有引擎顶栏，进入账号页时再检查本机。
    if (options) void inspect("");
    return api.onInstallProgress(progress => setJob(prev => prev?.id === progress.id ? { ...prev, progress } : prev));
  }, [api]);
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => setReady(undefined), 6000);
    return () => clearTimeout(timer);
  }, [ready]);

  /** 仅预选已配置的发行版，或首次从 Windows 切换时唯一的候选项。 */
  function preferred(id: string, available = distros ?? []) {
    const env = envs?.[id];
    // Windows 配置也可能带有默认的 Ubuntu 名称，不能当成用户的选择。
    if (env?.terminal !== "wsl") return available.length === 1 ? available[0] : null;
    const name = env.distro?.trim().toLowerCase();
    return available.find(item => item.toLowerCase() === name) ?? null;
  }
  /** 未知状态保留原有按钮，只有确实缺少时才灰显。 */
  function missing(id: string) {
    if (!api || !supported(id, providers)) return false;
    if (job?.id === id) return true;
    const target = host?.platform === "windows" && envs?.[id]?.terminal === "wsl" ? preferred(id) : "";
    const result = target === null ? undefined : checks[target];
    return result?.ok && !result.inventory.versions[id];
  }
  /** 关闭卡片不会向主进程发送取消请求。 */
  function close() {
    sequence.current++;
    setChecking(false);
    if (card?.done) setReady(undefined);
    setCard(undefined);
  }
  /** 选择 WSL 只显示候选项。只有明确新建已配置的 WSL 代理时才允许直接探测。 */
  async function chooseWsl(origin: Card, launch = false) {
    const seq = ++sequence.current;
    if (!launch) {
      setChecking(true);
      setCard({ ...origin, distro: null });
    }
    const available = await listDistros();
    if (seq !== sequence.current) return true;
    setDistros(available);
    setChecking(false);
    // 清单读取失败不能证明目标消失，主动新建时仍交给原启动流程。
    if (!available) return !launch;
    // 删除已移除的目标和过期错误，刷新列表本身不重新探测。
    setChecks(prev => Object.fromEntries(Object.entries(prev).filter(([name, result]) => !name || (result.ok && available.includes(name)))));
    const distro = preferred(origin.id, available);
    if (distro && launch) {
      const result = checks[distro]?.ok ? checks[distro] : await inspect(distro);
      if (seq !== sequence.current) return true;
      if (result.ok ? result.inventory.versions[origin.id] : result.error === "probe") {
        setCard(undefined);
        return false;
      }
    }
    setCard({ ...origin, distro });
    return true;
  }
  /** 两个入口共享安装进度，浏览顶栏或 Windows 卡片不会启动 WSL。 */
  function open(id: string, anchor?: HTMLElement, admin = false, launch = true) {
    if (!options || !api || !supported(id, providers)) return false;
    const seq = ++sequence.current;
    const env = envs?.[id];
    const configured = env?.terminal === "wsl" && host?.platform !== "native" ? env.distro?.trim() || null : "";
    // 顶栏始终能回到旧任务，新建代理只关心当前配置的目标。
    const current = (launch ? matchesTarget(job, id, configured) : job?.id === id) ? job : undefined;
    const origin = { id, anchor, distro: current?.inventory.distro ?? "", admin: current?.admin ?? admin };
    if (current) {
      setChecking(false);
      setCard(origin);
      return true;
    }
    /** 只允许最后一次点击继续，尤其不能在卡片已关闭时启动发行版。 */
    const show = (local: InstallResult) => {
      if (seq !== sequence.current) return true;
      const windows = local.ok ? local.inventory.platform === "windows" : /^win/i.test(navigator.platform);
      if (env?.terminal === "wsl" && windows) {
        // 已配置 WSL 时，日常切换引擎不弹安装提示，除非已经确认缺少命令。
        if (!launch && !missing(id)) return false;
        return chooseWsl(origin, launch);
      }
      if (!local.ok || local.inventory.versions[id]) return false;
      setReady(undefined);
      setChecking(false);
      setCard(origin);
      return true;
    };
    return checks[""] ? show(checks[""]) : inspect("").then(show);
  }
  /** 账号页只检查当前已保存的环境。复用安装任务，离开页面时不取消后台安装。 */
  function watchAccount(target: AccountTarget) {
    account.current = target;
    const { id } = target;
    /** 本机清单不能代替 WSL 中的检测，发行版不明确时也不擅自切换。 */
    async function check(): Promise<AccountInstallStatus> {
      if (!api) return "unknown";
      const builtin = supported(id, providers);
      const local = checks[""]?.ok ? checks[""] : await inspect("");
      if (!local.ok || account.current !== target) return "unknown";
      target.setNative(local.inventory.platform === "native");
      let result = local;
      if (local.inventory.platform === "windows" && envs?.[id]?.terminal === "wsl") {
        const configured = envs[id].distro?.trim();
        if (!configured || !isInstallDistro(configured)) return "unknown";
        const available = await listDistros();
        if (!available || account.current !== target) return "unknown";
        setDistros(available);
        const distro = preferred(id, available);
        // 已移除的指定发行版不能回退到默认发行版登录，自定义命令也遵守此限制。
        if (!distro) return "distroMissing";
        if (!builtin) return "unknown";
        const wsl = await inspect(distro);
        if (!wsl.ok) return wsl.error === "invalid" ? "distroMissing" : "unknown";
        if (account.current !== target) return "unknown";
        result = wsl;
      }
      if (!builtin) return "unknown";
      if (result.inventory.versions[id]) return "present";
      setChecking(false);
      setCard({ id, distro: result.inventory.distro, admin: false, account: target });
      return "missing";
    }
    void check().catch((): AccountInstallStatus => "unknown").then(status => {
      if (account.current === target) target.update(status);
    });
    return () => {
      if (account.current !== target) return;
      account.current = undefined;
      setCard(prev => prev?.account === target ? undefined : prev);
    };
  }
  useImperativeHandle(control?.gate, () => Object.assign(open, { watchAccount }));

  /** 再点同一个胶囊收起，选中已安装引擎则交还用量面板。 */
  function pick(id: string) {
    const toggle = card?.id === id && !card.anchor;
    close();
    setReady(undefined);
    if (!toggle) void open(id, undefined, false, false);
  }
  /** 切换清单目标不修改设置，成功后才落盘。 */
  function target(distro: string | null) {
    if (!card || checking) return;
    if (distro === null) return void chooseWsl(card);
    sequence.current++;
    setCard({ ...card, distro });
  }
  /** 同步检测结果与引擎自己的终端，后台完成时不切走当前引擎。 */
  function finish(origin: Card, inventory: Inventory, pwsh = false) {
    const { id } = origin;
    const { distro, platform, versions } = inventory;
    const previous = envs?.[id];
    pending.current.delete(distro);
    setChecks(prev => ({ ...prev, [distro]: { ok: true, inventory } }));
    setJob(prev => matchesTarget(prev, id, distro) ? undefined : prev);
    // 设置页使用当前终端安装，成功后直接回到账户，不改默认终端或创建代理。
    const target = account.current;
    const sameEnv = areProviderEnvironmentsEqual(previous, latestEnvs.current?.[id]);
    if (target?.id === id && sameEnv) {
      const configured = platform !== "native" && previous?.terminal === "wsl" ? previous.distro?.trim() : "";
      if (configured?.toLowerCase() === distro.toLowerCase()) {
        // 使重新打开设置时仍在途的旧清单失效，防止安装成功后又显示缺失。
        account.current = undefined;
        target.update("present");
        setCard(prev => prev?.account === target ? undefined : prev);
      }
    }
    if (origin.account) return;
    // 后台安装期间用户改了终端或发行版，只刷新清单，不覆盖新选择或弹出旧目标的新建按钮。
    if (!sameEnv) return;
    const local = previous?.terminal === "cmd" || previous?.terminal === "windows" ? previous.terminal : versions.pwsh ? "pwsh" : "windows";
    const terminal = distro ? "wsl" : pwsh ? "pwsh" : local;
    if (platform !== "native") options!.useEnvironment(id, { terminal, distro: distro || previous?.distro || "" });
    const done = { ...origin, distro, admin: !distro && origin.admin, done: true, pwsh };
    setCard(prev => prev?.id === id && prev.distro === origin.distro ? { ...done, anchor: prev.anchor } : prev);
    setReady(done);
  }
  /** 以新检测替代失败信息，也支持用户在外部安装后直接使用。 */
  async function recheck() {
    if (!card || card.distro === null || checking) return;
    const seq = ++sequence.current;
    setChecking(true);
    const result = await inspect(card.distro);
    if (sequence.current !== seq) return;
    setChecking(false);
    // 安装失败后复检也超时，仍可查看日志和重试，不要把它当作已经可以登录。
    if (cardJob?.error && !result.ok && result.error === "probe") return;
    setJob(prev => matchesTarget(prev, card.id, card.distro) ? undefined : prev);
    if (result.ok && result.inventory.versions[card.id] && (!card.distro || cardJob || card.account)) finish(card, result.inventory);
    else if (!result.ok && card.account && card.account === account.current) {
      card.account.update(card.distro && result.error === "invalid" ? "distroMissing" : "unknown");
      setCard(undefined);
    }
  }
  /** 只发送明确勾选的依赖标志，不传递任何待执行文本。 */
  async function start(inventory: Inventory, items: InstallItem[]) {
    if (!api || !card || card.distro === null || inventory.distro !== card.distro || busy || checking) return;
    const { id, distro } = card;
    // 重试沿用已确认的清单和已完成的进度，主进程复检后只执行仍缺少的步骤。
    const retry = cardJob?.error ? cardJob : undefined;
    const request = retry?.request ?? { id, distro, pwsh: items.includes("pwsh"), git: items.includes("git"), node: items.includes("node") };
    const progress = retry?.progress && { ...retry.progress, progress: 0, verifying: false, log: "" };
    setJob({ id, request, inventory: retry?.inventory ?? inventory, items: retry?.items ?? items, admin: card.admin, progress });
    const result = await api.install(request).catch((): InstallResult => ({ ok: false, error: "failed" }));
    if (result.ok) finish(card, result.inventory, request.pwsh && !!result.inventory.versions.pwsh);
    else if (distro && (result.error === "cancelled" || result.error === "invalid")) {
      setJob(undefined);
      if (result.error === "invalid") setChecks(prev => ({ ...prev, [distro]: result }));
    }
    else {
      const latest = await inspect(distro);
      if (latest.ok && latest.inventory.versions[id]) finish(card, latest.inventory, request.pwsh && !!latest.inventory.versions.pwsh);
      else if (result.error === "cancelled") setJob(undefined);
      else setJob(prev => prev && { ...prev, error: result.error });
    }
  }
  /** 只把未装的可选项交给用户关闭，缺少 winget 时不自动安装推荐项。 */
  function stepsFor(id: EngineId, inventory: Inventory) {
    return installPlan(id, inventory).map(step => ({ ...step, off: !!step.optional && (!inventory.winget || off.includes(step.id)) }));
  }
  return {
    options, proxy: control?.proxy, card, job, cardJob, ready, busy, checking, anchors, checks, host, stepsFor, missing, pick, close, target,
    distros: distros ?? [], distroListFailed: distros === null,
    configuredDistro: card && envs?.[card.id]?.terminal === "wsl" ? envs[card.id].distro : undefined,
    recheck, start, finish, cancel: () => api?.cancelInstall(), dismiss: () => setReady(undefined),
    toggle: (item: InstallItem) => setOff(prev => prev.includes(item) ? prev.filter(i => i !== item) : [...prev, item]),
  };
}

export type Installer = ReturnType<typeof useEngineInstall>;
