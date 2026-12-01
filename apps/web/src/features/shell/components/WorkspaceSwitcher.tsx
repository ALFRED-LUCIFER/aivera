// Deviation from the Main artboard (AIV-P1-055): it draws no workspace in the top bar; the ticket adds the name and,
// with two or more memberships, the "Switch workspace" menu.
import { useTranslations } from '@credalent/i18n/react';
import { Button } from '@credalent/ui';
import { useEffect, useId, useRef, type KeyboardEvent } from 'react';
import type { SwitcherOption } from '../domain/shell.ts';

export type WorkspaceSwitcherProps = {
  /** The open workspace's name. */
  name: string;
  /** Null with one workspace: only the name shows. */
  options: readonly SwitcherOption[] | null;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onSwitch: (workspaceId: string) => void;
};

const icon = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, 'aria-hidden': true };

export function WorkspaceSwitcher({ name, options, open, onToggle, onClose, onSwitch }: WorkspaceSwitcherProps) {
  const t = useTranslations('shell.workspaceSwitcher');
  const roles = useTranslations('members.roles');
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  // The opened menu takes focus on the current workspace, as the shell's navigation menu does on its first link.
  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    (menu?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu?.querySelector<HTMLElement>('button'))?.focus();
  }, [open]);
  // A press outside closes it. Not on blur: Safari does not focus a clicked button, so a blur would close the menu
  // before the click on a workspace lands.
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open, onClose]);
  if (!options) return <span className="max-w-48 truncate text-body font-semibold text-text">{name}</span>;

  const close = () => {
    onClose();
    buttonRef.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    const at = items.findIndex((item) => item === document.activeElement);
    const to = ({ ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 } as Record<string, number>)[
      e.key
    ];
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (to !== undefined) {
      e.preventDefault();
      items[(to + items.length) % items.length]?.focus();
    } else if (e.key === 'Tab') onClose();
  };
  return (
    <div ref={rootRef} className="relative">
      <Button
        variant="ghost"
        ref={buttonRef}
        aria-label={t('open', { name })}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={onToggle}
      >
        <span className="max-w-48 truncate text-text">{name}</span>
        <svg {...icon} className="size-4">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </Button>
      {open && (
        <ul
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={t('label')}
          onKeyDown={onKeyDown}
          className="absolute end-0 top-full z-40 mt-1 flex min-w-64 flex-col gap-0.5 rounded-card border border-border bg-surface-raised p-1 shadow-pop"
        >
          {options.map((option) => (
            <li key={option.id} role="none">
              <button
                type="button"
                role="menuitemradio"
                aria-checked={option.current}
                onClick={() => (option.current ? close() : onSwitch(option.id))}
                className="flex h-10 w-full cursor-pointer items-center gap-2 rounded-control px-2.5 text-start text-body text-text-2 transition-colors duration-120 ease-case pointer-coarse:min-h-11 motion-reduce:transition-none hover:bg-surface-subtle hover:text-text aria-checked:font-semibold aria-checked:text-text"
              >
                <svg {...icon} className={`size-4 shrink-0 ${option.current ? '' : 'invisible'}`}>
                  <path d="m5 12 5 5 9-10" />
                </svg>
                {t('option', { name: option.name, role: roles(option.role) })}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
