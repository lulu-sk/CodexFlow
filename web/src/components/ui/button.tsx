// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React from 'react';
import { cn } from '@/lib/utils';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'success' | 'warning' | 'info';
  // 增加更紧凑尺寸选项供特定按钮使用
  size?: 'default' | 'sm' | 'icon' | 'xs' | 'icon-sm';
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'default', size = 'default', ...props }, ref) => {
    const base = 'inline-flex items-center justify-center rounded-lg text-sm font-apple-medium transition-all duration-apple ease-apple focus-visible:outline focus-visible:outline-2 outline-[var(--cf-accent)] disabled:opacity-40 disabled:pointer-events-none whitespace-nowrap active:scale-[0.98]';
    const variants: Record<NonNullable<ButtonProps['variant']>, string> = {
      default: 'bg-[var(--cf-accent)] text-white hover:bg-[var(--cf-accent-hover)] focus-visible:outline-offset-2',
      secondary: 'bg-[var(--cf-surface-solid)] text-[var(--cf-text-primary)] hover:bg-[var(--cf-surface-hover)] border border-[var(--cf-border)] focus-visible:-outline-offset-1',
      outline: 'border border-[var(--cf-border-strong)] text-[var(--cf-text-primary)] hover:bg-[var(--cf-surface-hover)] focus-visible:-outline-offset-1',
      ghost: 'focus-visible:-outline-offset-1 text-[var(--cf-text-secondary)] hover:bg-[var(--cf-surface-hover)] hover:text-[var(--cf-text-primary)]',
      danger: 'bg-[var(--cf-red)] text-white hover:bg-[var(--cf-red-hover)] focus-visible:outline-offset-2',
      success: 'bg-[var(--cf-green)] text-white hover:bg-[var(--cf-green-hover)] focus-visible:outline-offset-2',
      warning: 'bg-[var(--cf-yellow)] text-[var(--cf-warning-foreground)] hover:bg-[var(--cf-yellow-hover)] focus-visible:outline-offset-2',
      info: 'bg-[var(--cf-teal)] text-white hover:bg-[var(--cf-teal-hover)] focus-visible:outline-offset-2'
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
