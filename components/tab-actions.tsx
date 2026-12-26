import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import * as Dialog from "@radix-ui/react-dialog";
import { useSettings } from "@get-bb/plugin-sdk/app";
import type { TabEntry } from "../lib/tabs-model";
import type { TabAppearance } from "../lib/tab-appearance";
import { Icon } from "./ui/icon";
import { cn } from "../lib/utils";
import { WorkspaceMembershipOptions } from "./workspace-membership-menu";
import { translate, type PluginLocale } from "../lib/plugin-locale";

const MAX_THREAD_TITLE_LENGTH = 300;

export interface RenameTabTarget {
  entry: TabEntry;
  title: string;
}

export function normalizeTabTitle(value: string): string | null {
  const title = value.trim();
  return title.length > 0 && title.length <= MAX_THREAD_TITLE_LENGTH ? title : null;
}

export const MAX_PROJECT_NAME_LENGTH = 200;
const MAX_PROJECT_ALIAS_LENGTH = 32;

export function normalizeProjectName(value: string): string | null {
  const name = value.trim();
  return name.length > 0 && name.length <= MAX_PROJECT_NAME_LENGTH ? name : null;
}

/** Empty clears the alias; the limit mirrors the stored appearance schema. */
export function normalizeProjectAlias(value: string): string | null {
  const alias = value.trim();
  return [...alias].length <= MAX_PROJECT_ALIAS_LENGTH && !/\p{Cc}/u.test(alias) ? alias : null;
}

/** The tab's project; `name` is set only for a BB project that can be renamed. */
export interface TabProjectActions {
  projectId: string;
  name?: string;
  onRename: (projectId: string, name: string) => void;
  onEditAlias: (projectId: string) => void;
  onSetColor: (projectId: string, color: number | null) => void;
}

interface TabActionsContextMenuProps {
  children: ReactNode;
  locale?: PluginLocale;
  entry: TabEntry;
  isPinned: boolean;
  isFavorite: boolean;
  appearance: TabAppearance;
  colorSaving: boolean;
  onSetColor: (threadId: string, color: number | null) => void;
  onSetFavorite: (entry: TabEntry, favorite: boolean) => void;
  onArchive: (entry: TabEntry) => void;
  onClose: (entry: TabEntry) => void;
  /** Compact layouts with subthreads only: the strip has no subthread button there. */
  onOpenSubthreads?: () => void;
  onCopyLink: (entry: TabEntry) => void;
  onMarkUnread: (entry: TabEntry) => void;
  onRename: (target: RenameTabTarget) => void;
  onSetPinned: (entry: TabEntry, pinned: boolean) => void;
  /** Compact layouts only: the strip cannot drag-reorder there. */
  onReorder?: () => void;
  project?: TabProjectActions;
  /** Narrow/touch layouts: expand submenus inside the menu instead of a flyout that can leave the screen. */
  inlineSubmenus?: boolean;
  title: string;
}

/** Tab actions belong to a tab, while host mutations remain with the caller. */
export function TabActionsContextMenu({
  children,
  entry,
  isPinned,
  isFavorite,
  appearance,
  colorSaving,
  onSetColor,
  onSetFavorite,
  onArchive,
  onClose,
  onOpenSubthreads,
  onCopyLink,
  onMarkUnread,
  onRename,
  onSetPinned,
  onReorder,
  project,
  inlineSubmenus = false,
  title,
  locale = "en",
}: TabActionsContextMenuProps) {
  const settings = useSettings();
  const afterClose = useRef<(() => void) | null>(null);
  const t = (key: Parameters<typeof translate>[1], variables?: Record<string, string | number>) =>
    translate(locale, key, variables);
  return (
    <ContextMenu.Root dir={locale === "ar" ? "rtl" : "ltr"}>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          className="bb-chat-tab-context-menu"
          aria-label={t("Actions for “{title}”", { title })}
          onCloseAutoFocus={() => {
            // Radix restores focus to the tab after the exit animation; open the modal only then.
            const open = afterClose.current;
            afterClose.current = null;
            if (open !== null) window.setTimeout(open, 0);
          }}
        >
          {/* On touch the finger covers the tab, so name it in the menu. */}
          {inlineSubmenus ? (
            <ContextMenu.Label className="bb-chat-tabs-workspace-menu-label bb-chat-tab-context-menu-title">
              {title}
            </ContextMenu.Label>
          ) : null}
          <ContextMenu.Item
            className="bb-chat-tab-context-menu-item"
            onSelect={() => onCopyLink(entry)}
          >
            <Icon name="Copy" aria-hidden />
            {t("Copy link")}
          </ContextMenu.Item>
          {onOpenSubthreads === undefined ? null : (
            <ContextMenu.Item
              className="bb-chat-tab-context-menu-item"
              onSelect={() => {
                afterClose.current = onOpenSubthreads;
              }}
            >
              <Icon name="GitBranch" aria-hidden />
              {t("Open subthread tree")}
            </ContextMenu.Item>
          )}
          <ContextMenu.Item
            className="bb-chat-tab-context-menu-item"
            onSelect={() => onMarkUnread(entry)}
          >
            <Icon name="Mail" aria-hidden />
            {t("Mark as unread")}
          </ContextMenu.Item>
          <ContextMenu.Item
            className="bb-chat-tab-context-menu-item"
            onSelect={() => onSetPinned(entry, !isPinned)}
          >
            <Icon name={isPinned ? "PinOff" : "Pin"} aria-hidden />
            {isPinned ? t("Unpin") : t("Pin")}
          </ContextMenu.Item>
          {onReorder === undefined ? null : (
            <ContextMenu.Item
              className="bb-chat-tab-context-menu-item"
              onSelect={() => {
                afterClose.current = onReorder;
              }}
            >
              <Icon name="ArrowUpDown" aria-hidden />
              {t("Reorder tabs")}
            </ContextMenu.Item>
          )}
          <ContextMenu.Item
            className="bb-chat-tab-context-menu-item"
            onSelect={() => onSetFavorite(entry, !isFavorite)}
          >
            <Icon name="Star" aria-hidden />
            {isFavorite ? t("Remove from favorites") : t("Add to favorites")}
          </ContextMenu.Item>
          <TabSubmenu inline={inlineSubmenus} icon="Circle" label={t("Tab color")}>
            <TabColorOptions
              entry={entry}
              appearance={appearance}
              colorSaving={colorSaving}
              onSetColor={onSetColor}
              locale={locale}
            />
          </TabSubmenu>
          {project === undefined ? null : (
            <TabSubmenu inline={inlineSubmenus} icon="Folder" label={t("Project")}>
              {project.name === undefined ? null : (
                <ContextMenu.Item
                  className="bb-chat-tab-context-menu-item"
                  onSelect={() => {
                    const name = project.name!;
                    afterClose.current = () => project.onRename(project.projectId, name);
                  }}
                >
                  <Icon name="Edit" aria-hidden />
                  {t("Rename in BB…")}
                </ContextMenu.Item>
              )}
              <ContextMenu.Item
                className="bb-chat-tab-context-menu-item"
                onSelect={() => {
                  afterClose.current = () => project.onEditAlias(project.projectId);
                }}
              >
                <Icon name="FolderEdit" aria-hidden />
                {t("Project alias")}…
              </ContextMenu.Item>
              <ContextMenu.Separator className="bb-chat-tab-context-menu-separator" />
              <ContextMenu.Label className="bb-chat-tabs-workspace-menu-label">
                {t("Project color")}
              </ContextMenu.Label>
              <ColorOptions
                value={appearance.projects[project.projectId]?.color ?? null}
                noneLabel={t("No color")}
                appearance={appearance}
                colorSaving={colorSaving}
                onSetColor={(color) => project.onSetColor(project.projectId, color)}
                locale={locale}
              />
            </TabSubmenu>
          )}
          {settings.values?.enableWorkspaces !== false ? (
            <TabSubmenu
              inline={inlineSubmenus}
              icon="ListTodo"
              label={t("Show in workspaces")}
              className="bb-chat-tabs-membership-menu"
            >
              <WorkspaceMembershipOptions entry={entry} locale={locale} />
            </TabSubmenu>
          ) : null}
          <ContextMenu.Item
            className="bb-chat-tab-context-menu-item"
            onSelect={() => {
              afterClose.current = () => onRename({ entry, title });
            }}
          >
            <Icon name="Edit" aria-hidden />
            {t("Rename")}
          </ContextMenu.Item>
          <ContextMenu.Separator className="bb-chat-tab-context-menu-separator" />
          <ContextMenu.Item
            className="bb-chat-tab-context-menu-item"
            onSelect={() => onArchive(entry)}
          >
            <Icon name="Archive" aria-hidden />
            {t("Archive")}
          </ContextMenu.Item>
          <ContextMenu.Item
            className="bb-chat-tab-context-menu-item"
            onSelect={() => onClose(entry)}
          >
            <Icon name="X" aria-hidden />
            {t("Close tab")}
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

function TabSubmenu({
  inline,
  icon,
  label,
  className,
  children,
}: {
  inline: boolean;
  icon: "Circle" | "Folder" | "ListTodo";
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  if (inline)
    return (
      <>
        <ContextMenu.Item
          className="bb-chat-tab-context-menu-item bb-chat-tabs-membership-trigger"
          aria-expanded={expanded}
          onSelect={(event) => {
            event.preventDefault();
            setExpanded((value) => !value);
          }}
        >
          <Icon name={icon} aria-hidden />
          {label}
          <Icon name="ChevronDown" className="bb-chat-tabs-inline-chevron" aria-hidden />
        </ContextMenu.Item>
        {expanded ? (
          <ContextMenu.Group className="bb-chat-tabs-inline-submenu" aria-label={label}>
            {children}
          </ContextMenu.Group>
        ) : null}
      </>
    );
  return (
    <ContextMenu.Sub>
      <ContextMenu.SubTrigger className="bb-chat-tab-context-menu-item bb-chat-tabs-membership-trigger">
        <Icon name={icon} aria-hidden />
        {label}
        <Icon name="ChevronRight" className="bb-chat-tabs-membership-chevron" aria-hidden />
      </ContextMenu.SubTrigger>
      <ContextMenu.Portal>
        <ContextMenu.SubContent
          className={cn("bb-chat-tab-context-menu", className)}
          sideOffset={4}
          collisionPadding={8}
        >
          {children}
        </ContextMenu.SubContent>
      </ContextMenu.Portal>
    </ContextMenu.Sub>
  );
}

function TabColorOptions({
  entry,
  appearance,
  colorSaving,
  onSetColor,
  locale = "en",
}: Pick<
  TabActionsContextMenuProps,
  "entry" | "appearance" | "colorSaving" | "onSetColor" | "locale"
>) {
  return (
    <ColorOptions
      value={appearance.tabs[entry.threadId] ?? null}
      noneLabel={translate(locale, "Use project color")}
      appearance={appearance}
      colorSaving={colorSaving}
      onSetColor={(color) => onSetColor(entry.threadId, color)}
      locale={locale}
    />
  );
}

/** `null` is the "inherit / none" choice; numbers are palette slots. */
function ColorOptions({
  value,
  noneLabel,
  appearance,
  colorSaving,
  onSetColor,
  locale,
}: {
  value: number | null;
  noneLabel: string;
  appearance: TabAppearance;
  colorSaving: boolean;
  onSetColor: (color: number | null) => void;
  locale: PluginLocale;
}) {
  return (
    <ContextMenu.RadioGroup
      value={String(value ?? "none")}
      onValueChange={(next) => onSetColor(next === "none" ? null : Number(next))}
    >
      <ContextMenu.RadioItem
        className="bb-chat-tab-context-menu-item"
        value="none"
        disabled={colorSaving}
      >
        <ContextMenu.ItemIndicator>
          <Icon name="Check" aria-hidden />
        </ContextMenu.ItemIndicator>
        {noneLabel}
      </ContextMenu.RadioItem>
      {appearance.palette.map((color, index) => (
        <ContextMenu.RadioItem
          key={index}
          className="bb-chat-tab-context-menu-item"
          value={String(index)}
          disabled={colorSaving}
        >
          <span
            className="bb-chat-tabs-color-swatch"
            style={{ backgroundColor: color }}
            aria-hidden
          />
          {translate(locale, "Color {number}", { number: index + 1 })}
          <ContextMenu.ItemIndicator>
            <Icon name="Check" aria-hidden />
          </ContextMenu.ItemIndicator>
        </ContextMenu.RadioItem>
      ))}
    </ContextMenu.RadioGroup>
  );
}

/** One text field in a modal: rename a chat or project, or edit a project alias. */
export interface TextEditRequest {
  title: string;
  description: string;
  label: string;
  value: string;
  maxLength: number;
  /** Shown when `normalize` rejects the input. */
  invalid: string;
  /** Shown when `submit` fails without its own message. */
  failed: string;
  normalize: (value: string) => string | null;
  submit: (value: string) => Promise<void>;
}

interface RenameTabDialogProps {
  locale?: PluginLocale;
  onClose: () => void;
  onRename: (entry: TabEntry, title: string) => Promise<void>;
  target: RenameTabTarget | null;
}

/** Explicit modal rename path from the context menu. */
export function RenameTabDialog({
  onClose,
  onRename,
  target,
  locale = "en",
}: RenameTabDialogProps) {
  const request = useMemo<TextEditRequest | null>(
    () =>
      target === null
        ? null
        : {
            title: translate(locale, "Rename chat"),
            description: translate(locale, "The new title will also be shown in the BB sidebar."),
            label: translate(locale, "New chat title"),
            value: target.title,
            maxLength: MAX_THREAD_TITLE_LENGTH,
            invalid: translate(locale, "Enter a title between 1 and 300 characters."),
            failed: translate(locale, "Could not rename the chat."),
            normalize: normalizeTabTitle,
            submit: (title) => onRename(target.entry, title),
          },
    [locale, onRename, target],
  );
  return <TextEditDialog locale={locale} request={request} onClose={onClose} />;
}

/** Keep `request` referentially stable while open: a new object resets the field. */
export function TextEditDialog({
  onClose,
  request,
  locale = "en",
}: {
  locale?: PluginLocale;
  onClose: () => void;
  request: TextEditRequest | null;
}) {
  const t = (key: Parameters<typeof translate>[1], variables?: Record<string, string | number>) =>
    translate(locale, key, variables);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setValue(request?.value ?? "");
    setError(null);
    setSaving(false);
  }, [request]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (request === null || saving) return;

    const next = request.normalize(value);
    if (next === null) {
      setError(request.invalid);
      return;
    }
    if (next === request.value) {
      onClose();
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await request.submit(next);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : request.failed);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog.Root
      open={request !== null}
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="bb-chat-tab-rename-overlay" />
        <Dialog.Content className="bb-chat-tab-rename-dialog" lang={locale}>
          <Dialog.Title className="bb-chat-tab-rename-title">{request?.title}</Dialog.Title>
          <Dialog.Description className="bb-chat-tab-rename-description">
            {request?.description}
          </Dialog.Description>
          <form onSubmit={(event) => void submit(event)}>
            <input
              autoFocus
              className="bb-chat-tab-rename-input"
              aria-label={request?.label}
              maxLength={request?.maxLength}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
            {error === null ? null : (
              <p className="bb-chat-tab-rename-error" role="alert">
                {error}
              </p>
            )}
            <div className="bb-chat-tab-rename-actions">
              <button
                type="button"
                className="bb-chat-tab-dialog-button"
                disabled={saving}
                onClick={onClose}
              >
                {t("Cancel")}
              </button>
              <button
                type="submit"
                className="bb-chat-tab-dialog-button bb-chat-tab-dialog-button-primary"
                disabled={saving}
              >
                {saving ? t("Saving…") : t("Save")}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
