import { Button, Checkbox, cn, FormControl } from "@mdcz/ui";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { ReactNode } from "react";
import { useT } from "../i18n";
import { normalizeEnabledSites } from "../settings/orderedSite";

type OrderedSiteFieldCheckboxState = boolean | "indeterminate";

export interface OrderedSiteFieldChip {
  label: string;
  monospace?: boolean;
  variant?: "outline" | "soft";
}

export type OrderedFieldOption = string | { value: string; label: string };

export interface OrderedSiteFieldRow<RowId extends string = string> {
  id: RowId;
  label: string;
  description?: string;
  chips?: OrderedSiteFieldChip[];
  checkboxState: OrderedSiteFieldCheckboxState;
  labelMonospace?: boolean;
  trailingControl?: ReactNode;
}

interface OrderedSiteFieldProps<RowId extends string = string> {
  value: string[];
  options: readonly OrderedFieldOption[];
  onChange: (sites: string[]) => void;
  compact?: boolean;
  rows?: OrderedSiteFieldRow<RowId>[];
  selectedCount?: number;
  totalCount?: number;
  onToggleRow?: (rowId: RowId, enabled: boolean) => void;
  onMoveRow?: (rowId: RowId, direction: -1 | 1) => void;
  onSelectAll?: () => void;
  onClearAll?: () => void;
}

const getChipClassName = (chip: OrderedSiteFieldChip): string =>
  cn(
    "rounded-[var(--radius-quiet-capsule)] px-2 py-0.5 text-[10px] text-muted-foreground",
    chip.variant === "outline" ? "border border-border/40 bg-surface-low" : "bg-surface-low",
    chip.monospace && "font-mono",
  );

export function OrderedSiteFieldEditor<RowId extends string = string>({
  value,
  options,
  onChange,
  compact = false,
  rows,
  selectedCount,
  totalCount,
  onToggleRow,
  onMoveRow,
  onSelectAll,
  onClearAll,
}: OrderedSiteFieldProps<RowId>) {
  const t = useT();
  const optionLabels = new Map(
    options.map((option) => (typeof option === "string" ? [option, undefined] : [option.value, option.label])),
  );
  const optionValues = [...optionLabels.keys()];
  const enabledSites = normalizeEnabledSites(value);
  const disabledSites = optionValues.filter((site) => !enabledSites.includes(site));
  const visibleSites = [...enabledSites, ...disabledSites];
  const usesCustomRows = Array.isArray(rows);
  const resolvedRows = (rows ??
    visibleSites.map((site) => ({
      id: site,
      label: optionLabels.get(site) ?? site,
      checkboxState: enabledSites.includes(site),
      labelMonospace: !optionLabels.get(site),
    }))) as OrderedSiteFieldRow<RowId>[];

  const setEnabledSites = (sites: string[]) => {
    onChange(normalizeEnabledSites(sites));
  };

  const toggleSite = (site: string, enabled: boolean) => {
    if (enabled) {
      setEnabledSites([...enabledSites, site]);
      return;
    }

    setEnabledSites(enabledSites.filter((candidate) => candidate !== site));
  };

  const moveSite = (site: string, direction: -1 | 1) => {
    const index = enabledSites.indexOf(site);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= enabledSites.length) {
      return;
    }

    const nextSites = [...enabledSites];
    [nextSites[index], nextSites[nextIndex]] = [nextSites[nextIndex], nextSites[index]];
    setEnabledSites(nextSites);
  };

  const handleToggleRow = (rowId: RowId, enabled: boolean) => {
    if (usesCustomRows) {
      onToggleRow?.(rowId, enabled);
      return;
    }

    toggleSite(rowId, enabled);
  };

  const handleMoveRow = (rowId: RowId, direction: -1 | 1) => {
    if (usesCustomRows) {
      onMoveRow?.(rowId, direction);
      return;
    }

    moveSite(rowId, direction);
  };

  const handleSelectAll = () => {
    if (usesCustomRows) {
      onSelectAll?.();
      return;
    }

    setEnabledSites(optionValues);
  };

  const handleClearAll = () => {
    if (usesCustomRows) {
      onClearAll?.();
      return;
    }

    setEnabledSites([]);
  };

  const enabledRows = resolvedRows.filter((row) => row.checkboxState !== false);
  const resolvedSelectedCount = selectedCount ?? enabledRows.length;
  const resolvedTotalCount = totalCount ?? resolvedRows.length;
  const canSelectAll = !usesCustomRows || onSelectAll !== undefined;
  const canClearAll = !usesCustomRows || onClearAll !== undefined;
  const canToggleRows = !usesCustomRows || onToggleRow !== undefined;

  return (
    <FormControl>
      <div className="w-full divide-y overflow-hidden rounded-[var(--radius-quiet-lg)] border border-border/60 bg-surface">
        {!compact && (
          <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
            <span className="mr-auto">
              {t.configForm.orderedSite.enabledCount(resolvedSelectedCount, resolvedTotalCount)}
            </span>
            <Button type="button" variant="ghost" size="xs" onClick={handleSelectAll} disabled={!canSelectAll}>
              {t.configForm.selectAll}
            </Button>
            <Button type="button" variant="ghost" size="xs" onClick={handleClearAll} disabled={!canClearAll}>
              {t.configForm.selectNone}
            </Button>
          </div>
        )}

        {resolvedRows.map((row) => {
          const enabled = row.checkboxState !== false;
          const enabledIndex = enabledRows.findIndex((candidate) => candidate.id === row.id);
          const hasDetails = Boolean(row.description) || (row.chips?.length ?? 0) > 0;
          const labelClassName = row.labelMonospace ? "font-mono text-xs" : "font-medium text-foreground";
          const moveDisabled =
            usesCustomRows && onMoveRow === undefined
              ? true
              : !enabled || enabledIndex < 0 || enabledIndex >= enabledRows.length - 1;
          const moveUpDisabled = usesCustomRows && onMoveRow === undefined ? true : !enabled || enabledIndex <= 0;

          return (
            <div
              key={row.id}
              className={cn(
                "grid grid-cols-[auto_1fr_auto] px-3",
                compact ? "items-center gap-2 py-1.5 text-xs" : "gap-3 text-sm",
                !compact && (hasDetails ? "items-start py-3" : "items-center py-2.5"),
                !enabled && "text-muted-foreground",
              )}
            >
              <Checkbox
                checked={row.checkboxState}
                disabled={!canToggleRows}
                aria-label={row.label}
                onCheckedChange={(checked) => handleToggleRow(row.id, checked === true)}
              />
              <div className={cn("min-w-0", hasDetails && "space-y-1")}>
                <div className="flex flex-wrap items-center gap-2">
                  {compact && (
                    <span className="inline-block w-4 shrink-0 text-center text-muted-foreground tabular-nums">
                      {enabled ? enabledIndex + 1 : "–"}
                    </span>
                  )}
                  <span className={cn(labelClassName, !enabled && "text-muted-foreground")}>{row.label}</span>
                  {row.chips?.map((chip) => (
                    <span key={`${row.id}-${chip.label}`} className={getChipClassName(chip)}>
                      {chip.label}
                    </span>
                  ))}
                </div>
                {row.description && <p className="text-xs leading-5 text-muted-foreground">{row.description}</p>}
              </div>
              <div className="flex items-center gap-2">
                {row.trailingControl ? <div className="shrink-0">{row.trailingControl}</div> : null}
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={moveUpDisabled}
                    onClick={() => handleMoveRow(row.id, -1)}
                    aria-label={t.configForm.orderedSite.moveUp(row.label)}
                  >
                    <ArrowUp className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={moveDisabled}
                    onClick={() => handleMoveRow(row.id, 1)}
                    aria-label={t.configForm.orderedSite.moveDown(row.label)}
                  >
                    <ArrowDown className="size-3.5" />
                  </Button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </FormControl>
  );
}
