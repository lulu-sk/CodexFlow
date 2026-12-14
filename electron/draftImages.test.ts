// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { cleanupPreviousImages } from "./draftImages";

it("只清理启动前的无引用缓存，保留草稿图片和本次新图片", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "draft-images-"));
  try {
    const project = path.join(root, "project");
    await mkdir(project);
    const saved = path.join(project, "saved.png");
    const stale = path.join(project, "stale.png");
    for (const file of [saved, stale]) {
      await writeFile(file, "image");
      await utimes(file, 1, 1);
    }
    await writeFile(path.join(project, "new.png"), "image");
    await cleanupPreviousImages(root, new Set([saved]), 2000);
    expect((await readdir(project)).sort()).toEqual(["new.png", "saved.png"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
