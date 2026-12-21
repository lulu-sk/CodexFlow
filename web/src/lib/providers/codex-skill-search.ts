// SPDX-License-Identifier: Apache-2.0
import type { InputRow } from "@/components/input-resources";
import { inputScorer } from "../../../../electron/inputSearch";

/** Codex 行内技能只查调用名、显示名和技能目录，带路径分隔符时查完整路径。 */
export function codexSkillMatches(items: InputRow[], query: string) {
  const term = query.trim();
  const enabled = items.filter(row => row.skill && !row.disabled);
  if (!term) return enabled;
  const scoreField = inputScorer(term, true);
  const basename = /[\\/]/.test(term);
  return enabled.map(row => {
    const name = row.skill!.slice(1), path = row.skillPath?.replaceAll("\\", "/") || "";
    const index = path.lastIndexOf("/skills/");
    const alias = basename ? path : index < 0 ? "" : path.slice(index + 8).replace(/\/SKILL\.md$/i, "");
    let score = Math.max(scoreField(name), scoreField(row.name));
    if (!basename && score && name.toLowerCase().startsWith(term.toLowerCase())) score += 100;
    if (alias && alias !== name) score = Math.max(score, scoreField(alias));
    return { row, score };
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score ||
    (a.row.name < b.row.name ? -1 : a.row.name > b.row.name ? 1 : 0)).map(item => item.row);
}
