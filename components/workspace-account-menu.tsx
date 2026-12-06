"use client";

import { useEffect, useRef, useState } from "react";
import { DropdownMenu } from "radix-ui";
import { BriefcaseBusiness, ChevronUp, CircleHelp, Eye, LogIn, LogOut, Scale, Settings2, ShieldCheck, UserRound } from "lucide-react";
import styles from "./workspace-account-menu.module.css";

export type WorkspaceAccountMenuProps = {
  user: { displayName: string; email: string } | null;
  page: string;
  collapsed: boolean;
  mobileOpen: boolean;
  canAccessAdmin: boolean;
  canAccessAttorney?: boolean;
  sampleAction?: {
    label: string;
    href?: string;
    disabled?: boolean;
    onSelect?: () => void;
  };
  onNavigate: (page: string) => void;
};

export function WorkspaceAccountMenu({ user, page, collapsed, mobileOpen, canAccessAdmin, canAccessAttorney = false, sampleAction, onNavigate }: WorkspaceAccountMenuProps) {
  const [open, setOpen] = useState(false);
  const [desktop, setDesktop] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const logoutForm = useRef<HTMLFormElement>(null);
  const skipFocusRestore = useRef(false);
  const previousContext = useRef({ page, collapsed, mobileOpen });
  const name = user ? user.displayName.trim() || user.email : "Guest workspace";
  const initials = user?.displayName.trim().split(/\s+/).filter(Boolean).map(part => part[0]).slice(0, 2).join("").toUpperCase() || user?.email.charAt(0).toUpperCase() || "U";
  const accountPage = ["account", "settings", "help"].includes(page);
  const showAdmin = !!user && canAccessAdmin;
  const showAttorney = !!user && canAccessAttorney;
  const SampleIcon = sampleAction?.label.toLowerCase().includes("sample") ? Eye : BriefcaseBusiness;
  const opensBeside = collapsed && desktop;

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1051px)");
    const updateDesktop = () => setDesktop(media.matches);
    updateDesktop();
    media.addEventListener("change", updateDesktop);
    return () => media.removeEventListener("change", updateDesktop);
  }, []);

  useEffect(() => {
    const previous = previousContext.current;
    previousContext.current = { page, collapsed, mobileOpen };
    if (previous.page !== page || previous.mobileOpen && !mobileOpen) skipFocusRestore.current = true;
    setOpen(false);
  }, [page, collapsed, mobileOpen]);

  useEffect(() => {
    const closeForNavigation = () => { skipFocusRestore.current = true; setOpen(false); };
    const closeForResize = () => {
      if (window.innerWidth <= 1050 && !mobileOpen) skipFocusRestore.current = true;
      setOpen(false);
    };
    window.addEventListener("popstate", closeForNavigation);
    window.addEventListener("resize", closeForResize);
    return () => {
      window.removeEventListener("popstate", closeForNavigation);
      window.removeEventListener("resize", closeForResize);
    };
  }, [mobileOpen]);

  function navigate(destination: string) {
    // Even the current route moves focus to main content. Do not steal it back.
    skipFocusRestore.current = true;
    setOpen(false);
    onNavigate(destination);
  }

  function selectSample() {
    // Give a newly opened dialog a stable return target, rather than a menu item
    // that is about to unmount. A guarded action also leaves focus here.
    trigger.current?.focus();
    sampleAction?.onSelect?.();
  }

  return <div className={`${styles.root} ${collapsed ? styles.collapsed : ""}`}>
    <DropdownMenu.Root modal={false} open={open} onOpenChange={value => {
      if (value) skipFocusRestore.current = false;
      setOpen(value);
    }}>
      <DropdownMenu.Trigger asChild>
        <button ref={trigger} type="button" className={`${styles.trigger} ${accountPage ? styles.current : ""}`} aria-label="Account & help" title={collapsed ? "Account & help" : undefined}>
          <span className={styles.avatar} aria-hidden="true">{user ? initials : <UserRound size={18} />}</span>
          <span className={styles.copy}><strong>{name}</strong><small>Account &amp; help</small></span>
          <ChevronUp className={styles.chevron} size={17} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={styles.menu} side={opensBeside ? "right" : "top"} align={opensBeside ? "end" : "start"} sideOffset={opensBeside ? 24 : 8} collisionPadding={12} aria-label="Account & help" onCloseAutoFocus={event => {
          const activeDialog = document.activeElement?.closest('[role="dialog"], dialog[open]');
          if (skipFocusRestore.current || activeDialog && activeDialog.getClientRects().length > 0) event.preventDefault();
          skipFocusRestore.current = false;
        }}>
          <DropdownMenu.Label className={styles.identityHeader}>
            <strong>{name}</strong>
            <span>{user ? user.email : "Account & help"}</span>
          </DropdownMenu.Label>
          <DropdownMenu.Group>
            {user && <DropdownMenu.Item className={styles.item} aria-current={page === "account" ? "page" : undefined} onSelect={() => navigate("account")}><UserRound size={17} aria-hidden="true" /><span>Account &amp; security</span></DropdownMenu.Item>}
            <DropdownMenu.Item className={styles.item} aria-current={page === "settings" ? "page" : undefined} onSelect={() => navigate("settings")}><Settings2 size={17} aria-hidden="true" /><span>Workspace settings</span></DropdownMenu.Item>
            <DropdownMenu.Item className={styles.item} aria-current={page === "help" ? "page" : undefined} onSelect={() => navigate("help")}><CircleHelp size={17} aria-hidden="true" /><span>Help &amp; guidance</span></DropdownMenu.Item>
          </DropdownMenu.Group>
          {(sampleAction || showAdmin || showAttorney) && <>
            <DropdownMenu.Separator className={styles.separator} />
            <DropdownMenu.Group>
              {sampleAction && (sampleAction.href && !sampleAction.disabled ? <DropdownMenu.Item asChild className={styles.item} onSelect={() => {
                skipFocusRestore.current = true;
                sampleAction.onSelect?.();
              }}><a href={sampleAction.href}><SampleIcon size={17} aria-hidden="true" /><span>{sampleAction.label}</span></a></DropdownMenu.Item> : <DropdownMenu.Item className={styles.item} disabled={sampleAction.disabled || !sampleAction.onSelect} onSelect={selectSample}><SampleIcon size={17} aria-hidden="true" /><span>{sampleAction.label}</span></DropdownMenu.Item>)}
              {showAttorney && <DropdownMenu.Item asChild className={styles.item} onSelect={() => { skipFocusRestore.current = true; }}><a href="/attorney"><Scale size={17} aria-hidden="true" /><span>Attorney portal</span></a></DropdownMenu.Item>}
              {showAdmin && <DropdownMenu.Item asChild className={styles.item} onSelect={() => { skipFocusRestore.current = true; }}><a href="/admin"><ShieldCheck size={17} aria-hidden="true" /><span>Admin portal</span></a></DropdownMenu.Item>}
            </DropdownMenu.Group>
          </>}
          <DropdownMenu.Separator className={styles.separator} />
          {user ? <DropdownMenu.Item className={`${styles.item} ${styles.signOut}`} onSelect={() => {
            skipFocusRestore.current = true;
            logoutForm.current?.requestSubmit();
          }}><LogOut size={17} aria-hidden="true" /><span>Sign out</span></DropdownMenu.Item> : <DropdownMenu.Item asChild className={styles.item} onSelect={() => { skipFocusRestore.current = true; }}><a href="/signup"><LogIn size={17} aria-hidden="true" /><span>Sign in to save</span></a></DropdownMenu.Item>}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
    {user && <form ref={logoutForm} action="/api/auth/logout" method="post" target="_top" hidden />}
  </div>;
}
