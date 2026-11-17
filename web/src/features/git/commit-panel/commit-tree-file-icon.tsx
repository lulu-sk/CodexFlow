// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { FileCode2, FileImage } from "lucide-react";
import { isImageFileName } from "@/lib/clipboardImages";

/** 按文件名选择图标，删除后的文件也能显示原来的类型。 */
export function CommitTreeFileIcon({ path }: { path: string }) {
  return isImageFileName(path)
    ? <FileImage aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--cf-accent)]" />
    : <FileCode2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--cf-text-secondary)]" />;
}
