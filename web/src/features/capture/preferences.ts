import { positions, type Tool, type Watermark } from "./image";
import { colors, dashes, defaults, fonts, formats, heads, type Style } from "./options";

const key = "capture.mark";

/** 与翻译偏好一样保存在当前应用配置里，独立于截图历史和图片内容。 */
function read(): Record<string, unknown> {
  try {
    const data = JSON.parse(localStorage.getItem(key) || "{}");
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {}
  return {};
}

/** 只合并本次主动修改的选项，避免预加载窗口、历史回看和其他工具覆盖新值。 */
export function remember(group: Tool | "common" | "effects", patch: Partial<Style> & {
  color?: string; position?: Watermark["position"]; rounded?: boolean; shadow?: boolean;
  strength?: number; smart?: boolean; sync?: boolean;
}) {
  const data = read();
  for (const [name, value] of Object.entries(patch)) data[group + "." + name] = value;
  try { localStorage.setItem(key, JSON.stringify(data)); } catch { /* 存储不可用时仍允许本次编辑。 */ }
}

/** 按各菜单允许的范围恢复，损坏或过期的字段单独回退。 */
export function readMarkOptions() {
  const data = read();
  /** 字体、线型和位置只接受菜单里仍有的选项。 */
  function choice<T extends string>(name: string, values: readonly T[]): T {
    return values.find(value => value === data[name]) ?? values[0];
  }
  /** 颜色选择器只支持六位色值，描边的空值表示自动。 */
  function color(name: string, fallback: string) {
    const value = data[name];
    return typeof value === "string" && /^#[a-f0-9]{6}$/i.test(value) ? value : fallback;
  }
  /** 仅文字字号允许小数。 */
  function number(name: string, min: number, max: number, fallback: number) {
    const value = data[name];
    return typeof value === "number" && value >= min && value <= max && (name === "text.size" || Number.isInteger(value)) ? value : fallback;
  }
  /** 保留显式关闭的开关。 */
  function flag(name: string, fallback = false) {
    const value = data[name];
    return typeof value === "boolean" ? value : fallback;
  }
  /** 三种画线工具各自保留笔宽和线型。 */
  function line(tool: "rect" | "pen" | "arrow") {
    return { ...defaults, width: number(tool + ".width", 1, 48, defaults.width), dash: choice(tool + ".dash", dashes) };
  }
  /** 序号进度和文字内容属于当前图片，只恢复排版。 */
  function label(tool: keyof typeof fonts) {
    return { ...defaults, font: choice(tool + ".font", fonts[tool]), outline: flag(tool + ".outline", defaults.outline),
      size: number(tool + ".size", 8, tool === "num" ? 96 : 120, defaults.size) };
  }
  const styles: Partial<Record<Tool, Style>> = {
    rect: { ...line("rect"), fill: flag("rect.fill"), radius: number("rect.radius", 0, 100, 0) },
    pen: line("pen"), arrow: { ...line("arrow"), heads: choice("arrow.heads", heads.arrow) },
    mosaic: { ...defaults, brush: flag("mosaic.brush"), width: number("mosaic.width", 2, 80, 24), block: number("mosaic.block", 3, 48, defaults.block) },
    num: { ...label("num"), format: choice("num.format", formats), heads: choice("num.heads", heads.num) },
    text: { ...label("text"), bold: flag("text.bold", defaults.bold), italic: flag("text.italic"),
      outlineColor: color("text.outlineColor", ""), outlineWidth: number("text.outlineWidth", 0, 16, 0),
      background: flag("text.background"), backgroundColor: color("text.backgroundColor", defaults.backgroundColor),
      backgroundOpacity: number("text.backgroundOpacity", 0, 100, defaults.backgroundOpacity) },
  };
  const watermark: Watermark = { text: "", position: choice("watermark.position", positions), color: color("watermark.color", "#505050"),
    style: { ...label("watermark"), opacity: number("watermark.opacity", 5, 100, 42) } };
  return { styles, watermark, color: color("common.color", colors[0]), solid: color("solid.color", colors[4]),
    opacity: number("common.opacity", 5, 100, defaults.opacity), smart: flag("mosaic.smart"), sync: flag("mosaic.sync"),
    effects: { rounded: flag("effects.rounded"), shadow: flag("effects.shadow"), radius: number("effects.radius", 1, 120, 12),
      strength: number("effects.strength", 1, 48, 8) } };
}
