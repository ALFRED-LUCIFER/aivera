'use client';

import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { Fragment, useRef, useState, type ReactElement, type ReactNode } from 'react';

export type TooltipProps = {
  content: ReactNode;
  /** One focusable element, e.g. a Button; it shows the tooltip on hover and on keyboard focus. */
  children: ReactElement;
  side?: 'top' | 'right' | 'bottom' | 'left';
  /**
   * A tap (or click) opens it too, for a trigger that does nothing else, such as a chart value (AIV-P1-175), and it
   * stays open while the trigger has focus, even when the page scrolls the trigger into view. Never on a control with
   * an action: the click is taken by the tooltip.
   */
  openOnTap?: boolean;
};

/**
 * Supplementary only: the same information must also be on screen or in the trigger's accessible name, because
 * touch users never see a tooltip. Never wrap a disabled control (it cannot take focus or hover).
 * Radix shows it on focus and hover, hides it on Escape and links it with aria-describedby (WCAG 1.4.13).
 */
// shortcut: Radix sides are physical (left/right), so side="left"/"right" does not flip in RTL; map start/end when Arabic ships
export function Tooltip({ content, children, side = 'top', openOnTap = false }: TooltipProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const escaped = useRef(false);
  // Radix also closes on any scroll around the trigger, as Tab scrolls a focused value into view; Escape and blur close.
  const onOpenChange = (next: boolean) => {
    if (next) escaped.current = false;
    setOpen(next || (openOnTap && !escaped.current && document.activeElement === trigger.current));
  };
  // Held open while focused, it renders beside its trigger, inside the page's landmarks, not in a portal at the body's end.
  const Layer = openOnTap ? Fragment : TooltipPrimitive.Portal;
  return (
    <TooltipPrimitive.Provider delayDuration={300}>
      <TooltipPrimitive.Root open={open} onOpenChange={onOpenChange}>
        <TooltipPrimitive.Trigger
          ref={trigger}
          asChild
          // Radix closes a tooltip on click; the default prevented, it stays open (touch has no hover or focus).
          onClick={
            openOnTap
              ? (event) => {
                  event.preventDefault();
                  setOpen(true);
                }
              : undefined
          }
        >
          {children}
        </TooltipPrimitive.Trigger>
        <Layer>
          <TooltipPrimitive.Content
            side={side}
            sideOffset={4}
            onEscapeKeyDown={() => {
              escaped.current = true;
            }}
            className="z-50 max-w-xs rounded-control bg-action px-2 py-1 text-meta text-on-action shadow-pop transition-opacity duration-120 ease-case starting:opacity-0 motion-reduce:transition-none"
          >
            {content}
          </TooltipPrimitive.Content>
        </Layer>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}
