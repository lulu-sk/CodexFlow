// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { useState } from "react";

export type GitDiffImagePane = { title: string; src: string };

/** 按版本并排展示图片；任一图片解码失败时回到该入口的提示。 */
export function GitDiffImagePreview({
  panes,
  notice,
  fallback,
}: {
  panes: readonly GitDiffImagePane[];
  notice?: string;
  fallback: React.ReactNode;
}): JSX.Element {
  const [failedImage, setFailedImage] = useState<string>();
  if (panes.some(({ src }) => src === failedImage)) return <>{fallback}</>;

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--cf-surface-muted)]">
      {notice ? (
        <p role="status" className="cf-git-inline-note border-b border-[var(--cf-border)] px-3 py-1.5 text-xs text-[var(--cf-text-secondary)]">
          {notice}
        </p>
      ) : null}
      <div className="grid min-h-0 flex-1 auto-cols-fr grid-flow-col divide-x divide-[var(--cf-border)]">
        {panes.map(({ src, title }, index) => (
          <figure key={index} className="flex min-h-0 min-w-0 flex-col">
            <figcaption title={title} className="truncate border-b border-[var(--cf-border)] px-3 py-1.5 text-xs text-[var(--cf-text-secondary)]">
              {title}
            </figcaption>
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3">
              <img
                src={src}
                alt={title}
                className="max-h-full max-w-full object-contain"
                onError={() => setFailedImage(src)}
              />
            </div>
          </figure>
        ))}
      </div>
    </div>
  );
}
