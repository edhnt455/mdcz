import { cn } from "@mdcz/ui";
import { LoaderCircle } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { ProfileCapsule } from "./ProfileCapsule";
import { AdvancedSettingsFooterContent } from "./SettingsFooter";
import { SettingsSearch } from "./SettingsSearch";
import { useOptionalSettingsSearch } from "./SettingsSearchContext";
import { useSettingsInFlightSaves } from "./SettingsServices";
import { type FieldAnchor, SECTION_ORDER } from "./settingsRegistry";

type SettingsSectionId = FieldAnchor | "advancedSettings";

interface SettingsLayoutProps {
  searchDisabled?: boolean;
  initialSection?: FieldAnchor;
  profiles: string[];
  activeProfile: string | null;
  profileLoading?: boolean;
  profileBusy?: boolean;
  onSwitchProfile: (name: string) => void;
  onCreateProfile: () => void;
  onDeleteProfile: (name: string) => void;
  onResetConfig: () => void;
  onExportProfile: () => void;
  onImportProfile: () => void;
  children: ReactNode;
}

export function SettingsLayout({
  searchDisabled = false,
  initialSection,
  profiles,
  activeProfile,
  profileLoading = false,
  profileBusy = false,
  onSwitchProfile,
  onCreateProfile,
  onDeleteProfile,
  onResetConfig,
  onExportProfile,
  onImportProfile,
  children,
}: SettingsLayoutProps) {
  const t = useT();
  const inFlightSaves = useSettingsInFlightSaves();
  const search = useOptionalSettingsSearch();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(initialSection ?? "paths");
  const navigationRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const sections: { id: SettingsSectionId; label: string }[] = SECTION_ORDER.filter((id) => {
    return !search || search.hasActiveFilters || search.isAnchorVisible(id);
  }).map((id) => ({ id, label: t.settingsFields.sections[id].label }));
  if (search?.hasVisibleAdvancedEntries) {
    sections.push({ id: "advancedSettings", label: t.settings.subsections.advanced });
  }
  const filter = search?.parsedQuery.raw ?? "";
  const hasActiveFilters = Boolean(search?.hasActiveFilters);
  const hasAdvanced = Boolean(search?.hasVisibleAdvancedEntries);
  const lastSection = useRef<SettingsSectionId>(initialSection ?? "paths");

  function jump(id: SettingsSectionId) {
    const container = scrollContainerRef.current;
    const target = container?.querySelector<HTMLElement>(`#settings-${id}`);
    if (!container || !target) return;
    lastSection.current = id;
    container.scrollTop += target.getBoundingClientRect().top - container.getBoundingClientRect().top - 20;
  }

  useLayoutEffect(() => {
    lastSection.current = initialSection ?? "paths";
    jump(lastSection.current);
  }, [initialSection]);

  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    const content = contentRef.current;
    if (!container || !content || searchDisabled) return;
    if (hasActiveFilters) {
      container.scrollTop = 0;
      return;
    }

    let pending = true;
    const sync = () => {
      const anchors = content.querySelectorAll<HTMLElement>("[data-settings-section]");
      if (!anchors.length) return;
      if (pending) {
        pending = false;
        jump(lastSection.current);
      }
      const top = container.getBoundingClientRect().top + 32;
      const atEnd =
        container.scrollTop > 0 && container.scrollTop + container.clientHeight >= container.scrollHeight - 1;
      let current = anchors[0];
      for (const anchor of anchors) {
        if (!atEnd && anchor.getBoundingClientRect().top > top) break;
        current = anchor;
      }
      const id = current.dataset.settingsSection as SettingsSectionId;
      lastSection.current = id;
      setActiveSection(id);
    };
    // The form mounts after the lazy chunk resolves and can resize as controls appear.
    const observer = new ResizeObserver(sync);
    observer.observe(content);
    observer.observe(container);
    container.addEventListener("scroll", sync);
    sync();
    return () => {
      observer.disconnect();
      container.removeEventListener("scroll", sync);
    };
  }, [hasActiveFilters, filter, searchDisabled]);

  useLayoutEffect(() => {
    const current = navigationRef.current?.querySelector('[aria-current="location"]');
    current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeSection, hasActiveFilters]);

  useLayoutEffect(() => {
    if (!hasAdvanced && lastSection.current === "advancedSettings" && !hasActiveFilters) jump("paths");
  }, [hasAdvanced, hasActiveFilters]);

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-surface">
      <header className="z-30 shrink-0 border-b border-border/40">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-3 px-4 py-4 sm:px-8 sm:py-5">
          <div className="flex min-w-0 items-center gap-3">
            <h1 className="font-numeric text-lg font-semibold tracking-tight text-foreground">
              {t.settings.layout.title}
            </h1>
            {hasActiveFilters && search && (
              <span className="rounded-full bg-surface-low px-2.5 py-1 text-xs text-muted-foreground">
                {t.settings.layout.matchCount(search.resultCount)}
              </span>
            )}
          </div>
          <div className="flex min-w-0 flex-1 basis-full items-center justify-end gap-2.5 sm:flex-none sm:basis-auto">
            <SettingsSearch disabled={searchDisabled} className="min-w-0 sm:w-64" />
            <ProfileCapsule
              profiles={profiles}
              activeProfile={activeProfile}
              isLoading={profileLoading}
              isBusy={profileBusy}
              onSwitchProfile={onSwitchProfile}
              onCreateProfile={onCreateProfile}
              onDeleteProfile={onDeleteProfile}
              onResetConfig={onResetConfig}
              onExportProfile={onExportProfile}
              onImportProfile={onImportProfile}
            />
          </div>
        </div>
      </header>
      <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col lg:flex-row-reverse">
        {!hasActiveFilters && (
          <nav
            ref={navigationRef}
            aria-label={t.settings.layout.sections}
            className="flex shrink-0 gap-4 overflow-x-auto border-b border-border/40 px-4 sm:px-8 lg:my-6 lg:w-44 lg:flex-col lg:gap-1 lg:overflow-y-auto lg:border-b-0 lg:border-l lg:px-0"
          >
            {sections.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-current={id === activeSection ? "location" : undefined}
                aria-controls={`settings-${id}`}
                disabled={searchDisabled}
                onClick={() => jump(id)}
                className={cn(
                  "shrink-0 cursor-pointer whitespace-nowrap border-b-2 py-2.5 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring lg:border-b-0 lg:border-l-2 lg:px-4",
                  id === activeSection
                    ? "border-primary font-semibold text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </nav>
        )}
        <div
          data-settings-scroll
          ref={scrollContainerRef}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain"
        >
          <div ref={contentRef} className="mx-auto max-w-5xl px-4 py-5 sm:px-8">
            {children}
          </div>
        </div>
      </div>

      <footer className="shrink-0 border-t border-border/40">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-8">
          <p role="status" className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            {inFlightSaves > 0 && <LoaderCircle aria-hidden="true" className="size-3.5 shrink-0 animate-spin" />}
            {inFlightSaves > 0 ? t.common.saving : t.settings.layout.autoSaveHint}
          </p>
          {search && (
            <AdvancedSettingsFooterContent
              hasActiveFilters={search.hasActiveFilters}
              isAdvancedVisible={search.isAdvancedVisible}
              onToggleShowAdvanced={search.toggleShowAdvanced}
            />
          )}
        </div>
      </footer>
    </div>
  );
}
