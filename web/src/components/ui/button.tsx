// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React from 'react';
import { cn } from '@/lib/utils';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'success' | 'warning' | 'info';
  // 增加更紧凑尺寸选项供特定按钮使用
  size?: 'default' | 'sm' | 'icon' | 'xs' | 'icon-sm';
}

/** 弹窗容器设为 true，里面的按钮用扁平样式；弹窗外保持带投影的样式。 */
export const FlatButtonContext = React.createContext(false);

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'default', size = 'default', ...props }, ref) => {
    const flat = React.useContext(FlatButtonContext);
    const base = cn(
      'inline-flex items-center justify-center text-sm font-apple-medium transition-all duration-apple ease-apple disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap active:scale-[0.98]',
      flat
        ? 'rounded-lg focus-visible:outline focus-visible:outline-2 outline-[var(--cf-accent)]'
        : 'rounded-apple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cf-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--cf-app-bg)]'
    );
    const solid = flat ? 'focus-visible:outline-offset-2' : 'shadow-apple hover:shadow-apple-md dark:shadow-apple-dark dark:hover:shadow-apple-dark-md';
    const variants: Record<NonNullable<ButtonProps['variant']>, string> = {
      default: cn('bg-[var(--cf-accent)] text-white hover:bg-[var(--cf-accent-hover)]', solid),
      secondary: cn(
        'bg-[var(--cf-surface-solid)] text-[var(--cf-text-primary)] hover:bg-[var(--cf-surface-hover)] border border-[var(--cf-border)]',
        flat ? 'focus-visible:-outline-offset-1' : 'shadow-apple-sm hover:shadow-apple dark:shadow-apple-dark-sm dark:hover:shadow-apple-dark'
      ),
      outline: cn(
        'border text-[var(--cf-text-primary)] hover:bg-[var(--cf-surface-hover)]',
        flat ? 'border-[var(--cf-border-strong)] focus-visible:-outline-offset-1' : 'border-[var(--cf-border)] hover:border-[var(--cf-border-strong)]'
      ),
      ghost: cn('text-[var(--cf-text-secondary)] hover:bg-[var(--cf-surface-hover)] hover:text-[var(--cf-text-primary)]', flat && 'focus-visible:-outline-offset-1'),
      danger: cn('bg-[var(--cf-red)] text-white hover:bg-[var(--cf-red-hover)]', solid),
      success: cn('bg-[var(--cf-green)] text-white hover:bg-[var(--cf-green-hover)]', solid),
      warning: cn('bg-[var(--cf-yellow)] text-[var(--cf-warning-foreground)] hover:bg-[var(--cf-yellow-hover)]', solid),
      info: cn('bg-[var(--cf-teal)] text-white hover:bg-[var(--cf-teal-hover)]', solid)
    };
    const sizes: Record<NonNullable<ButtonProps['size']>, string> = {
      default: 'h-10 px-4 py-2',
      sm: 'h-9 px-3 text-xs',
      xs: 'h-7 px-2 text-xs',
      icon: 'h-10 w-10',
      'icon-sm': 'h-7 w-7'
    };
    return (
      <button ref={ref} data-cf-danger={variant === "danger" || undefined} className={cn(base, variants[variant], sizes[size], className)} {...props} />
    );
  }
);
Button.displayName = 'Button';
