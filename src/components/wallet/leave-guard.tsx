"use client";

import { useEffect, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

/**
 * Asks before a deposit screen is left while its request is still open, and
 * runs `onLeave` (which cancels it) only when the person chooses to go.
 *
 * Two ways out are covered:
 *
 *  - In-app links, including the header's Back control. Next's App Router has
 *    no navigation-blocking API, so this listens for link clicks in the capture
 *    phase — before `<Link>` handles them — for same-origin, same-tab
 *    navigations to a different page.
 *  - The browser's Back (button, swipe, history). While active, one sentinel
 *    entry for this same URL is put on the history stack, so Back pops the
 *    sentinel instead of leaving; that is the moment to ask. Staying puts the
 *    sentinel back; leaving cancels, then steps back past it.
 *
 * `keepLabel` adds a third choice — leave WITHOUT cancelling — for a flow
 * whose request is meant to be picked up later (INR). Nothing is ever
 * cancelled silently: cancelling is always the person's explicit choice.
 *
 * Closing the tab or reloading is not intercepted; reopening the screen
 * resumes the request. Extracted unchanged from the USDT deposit flow.
 */
const HISTORY = "history";
const MARKER = "depositLeaveGuard";

export function LeaveGuard({
  active,
  title,
  description,
  leaveLabel,
  leavingLabel,
  keepLabel,
  onLeave,
}: {
  active: boolean;
  title: string;
  description: React.ReactNode;
  /** The button that runs `onLeave`. */
  leaveLabel: string;
  leavingLabel: string;
  /** When set, a button that leaves without running `onLeave`. */
  keepLabel?: string;
  onLeave: () => Promise<void>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [target, setTarget] = useState<string | null>(null);
  const [leaving, startLeaving] = useTransition();

  useEffect(() => {
    if (!active) return;
    function onClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.target && anchor.target !== "_self") return;
      if (anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname === pathname) return;
      event.preventDefault();
      event.stopPropagation();
      setTarget(url.pathname + url.search + url.hash);
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [active, pathname]);

  useEffect(() => {
    if (!active) return;
    const pushSentinel = () => {
      const current = window.history.state as Record<string, unknown> | null;
      if (current?.[MARKER]) return;
      window.history.pushState({ ...(current ?? {}), [MARKER]: true }, "", window.location.href);
    };
    pushSentinel();
    function onPopState() {
      // The sentinel was popped and we are still on this URL: ask first.
      if (window.location.pathname === pathname) setTarget(HISTORY);
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [active, pathname]);

  function stay() {
    if (target === HISTORY) {
      const current = window.history.state as Record<string, unknown> | null;
      window.history.pushState({ ...(current ?? {}), [MARKER]: true }, "", window.location.href);
    }
    setTarget(null);
  }

  function go(destination: string) {
    setTarget(null);
    if (destination === HISTORY) window.history.back();
    else router.push(destination);
  }

  function leave() {
    if (!target) return;
    const destination = target;
    startLeaving(async () => {
      await onLeave();
      go(destination);
    });
  }

  return (
    <Sheet open={target !== null} onOpenChange={(open) => !open && !leaving && stay()}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        <SheetFooter className="flex-col gap-2 sm:flex-col">
          <Button variant="brand" size="lg" block onClick={stay} disabled={leaving}>
            Stay
          </Button>
          {keepLabel ? (
            <Button
              variant="outline"
              size="lg"
              block
              onClick={() => target && go(target)}
              disabled={leaving}
            >
              {keepLabel}
            </Button>
          ) : null}
          <Button variant="outline" size="lg" block onClick={leave} disabled={leaving}>
            {leaving ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            {leaving ? leavingLabel : leaveLabel}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
