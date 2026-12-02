// A "Thread Commander" row under bb's New thread button. bb has no slot for
// a row there, so this overlay finds bb's sidebar header by its test id and
// adds a host element after it, as Tokenomics does for its sidebar donuts.
// If bb's markup changes, the row disappears and the page keeps working.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/** The navPanel's route. bb's navigation hook lists no items outside its own sidebar, so the row links by path. */
export const PANEL_PATH = "/plugins/thread-commander/commander";
const ANCHOR = '[data-testid="app-sidebar-top-reserve-row"]';
const HOST_ATTRIBUTE = "data-thread-commander-link";

/** Keep one host element right after bb's header row, re-adding it when bb re-renders the sidebar. */
function useHost(): { host: HTMLElement | null; path: string } {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [path, setPath] = useState(() => location.pathname);
  useEffect(() => {
    let current: HTMLElement | null = null;
    let frame: number | null = null;
    const pass = () => {
      frame = null;
      // bb re-renders the sidebar on every route change, so this also tracks the route.
      setPath(location.pathname);
      const anchor = document.querySelector(ANCHOR);
      if (current && anchor && anchor.nextElementSibling === current) return;
      current?.remove();
      current = null;
      if (anchor?.parentElement) {
        current = document.createElement("div");
        current.setAttribute(HOST_ATTRIBUTE, "");
        anchor.after(current);
      }
      setHost(current);
    };
    const observer = new MutationObserver((records) => {
      // Ignore changes inside our own row.
      if (records.every((r) => current?.contains(r.target))) return;
      if (frame === null) frame = requestAnimationFrame(pass);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const onPop = () => setPath(location.pathname);
    window.addEventListener("popstate", onPop);
    pass();
    return () => {
      observer.disconnect();
      window.removeEventListener("popstate", onPop);
      if (frame !== null) cancelAnimationFrame(frame);
      current?.remove();
    };
  }, []);
  return { host, path };
}

export function SidebarLink() {
  const { host, path } = useHost();
  if (!host) return null;
  const active = path.startsWith(PANEL_PATH);
  return createPortal(
    <div className="px-2 pb-1">
      <a
        href={PANEL_PATH}
        onClick={(event) => {
          // A plain click routes inside bb; modified clicks keep the browser's behavior.
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          history.pushState({}, "", PANEL_PATH);
          dispatchEvent(new PopStateEvent("popstate"));
        }}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm text-sidebar-foreground no-underline hover:bg-sidebar-accent",
          active && "bg-sidebar-accent font-medium",
        )}
      >
        <Icon name="Layers" className="size-4 text-muted-foreground" />
        Thread Commander
      </a>
    </div>,
    host,
  );
}
