// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { inputSkill, listInputSkills } from "./inputTools";

it("技能只解析头部，尊重引擎的手动调用限制", () => {
  const header = "\uFEFF---\r\nname: review\r\ndescription: '检查修改'\r\ndisable-slash-command: true\r\n---\r\nuser-invocable: false";
  expect(inputSkill(header, "demo", "antigravity", true)).toEqual({ name: "review", description: "检查修改", disabled: true, project: true });
  expect(inputSkill(header, "demo", "claude", false)?.disabled).toBe(false);
  expect(inputSkill("---\nuser-invocable: false\n---", "demo", "grok", false)?.disabled).toBe(true);
  expect(inputSkill("---\nname: /exit\n---", "demo", "codex", true)).toBeNull();
  expect(inputSkill("---\nname: 'exit review'\n---", "demo", "claude", true)).toBeNull();
  expect(inputSkill("---\nname: review\nuser-invocable: false", "demo", "claude", true)).toBeNull();
  expect(inputSkill("---\nname: 'review' # note\n---", "demo", "claude", true)?.name).toBe("review");
});

it("拒绝未登记的项目和不合法的发行版名", async () => {
  await expect(listInputSkills({ provider: "claude", root: "unknown" }, [])).rejects.toThrow();
  await expect(listInputSkills({ provider: "codex", wsl: true, distro: "../outside" }, [])).rejects.toThrow();
});
