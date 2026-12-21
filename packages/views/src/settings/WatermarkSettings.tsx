import { POSTER_BADGE_IMAGE_EXTENSIONS, POSTER_BADGE_LOOKS } from "@mdcz/shared/posterBadges";
import { Button } from "@mdcz/ui";
import { FolderOpen, Loader2 } from "lucide-react";
import { useState } from "react";
import { useWatch } from "react-hook-form";
import { toast } from "sonner";
import { useLoad } from "../common/useLoad";
import { BoolField, EnumField, NumberField } from "../config-form/FieldRenderer";
import { useT } from "../i18n";
import { PosterBadgeItemsField } from "./PosterBadgeItemsField";
import { POSTER_BADGE_LOOK_KEYS, PosterBadgePreview } from "./PosterBadgePreview";
import { useOptionalSettingsSearch } from "./SettingsSearchContext";
import { useSettingsServices } from "./SettingsServices";
import { useHasRenderableFields } from "./sectionVisibility";

const BADGE_IMAGE_EXTENSION_LABEL = POSTER_BADGE_IMAGE_EXTENSIONS.map((extension) => `.${extension}`).join(" / ");
export const WATERMARK_FIELD_KEYS = ["download.tagBadges", ...POSTER_BADGE_LOOK_KEYS] as const;

export function WatermarkSettings() {
  const text = useT().settings.downloadTopics;
  const search = useOptionalSettingsSearch();
  const [enabled, downloadPoster, look] = useWatch({
    name: ["download.tagBadges", "download.downloadPoster", "download.tagBadgeLook"],
  });
  const visible = useHasRenderableFields(WATERMARK_FIELD_KEYS);
  if (!visible) return null;
  return (
    <>
      <BoolField name="download.tagBadges" />
      {(enabled || search?.hasActiveFilters) && (
        <div className="@container">
          <div className="grid gap-x-8 gap-y-4 @3xl:grid-cols-[minmax(0,1fr)_13rem]">
            <div className="@container min-w-0 space-y-3">
              <EnumField
                name="download.tagBadgeLook"
                options={POSTER_BADGE_LOOKS.map((value) => ({ value, label: text.badgeLooks[value] }))}
              />
              {look === "image" && <BadgeImageFolder />}
              <p className="text-xs text-muted-foreground">{text.badgeRows.hint}</p>
              <PosterBadgeItemsField />
              <NumberField name="download.tagBadgeSizePercent" min={25} max={300} />
              <NumberField name="download.tagBadgeOpacity" min={10} max={100} />
              <NumberField name="download.tagBadgeInsetPercent" min={0} max={20} />
            </div>
            {enabled && downloadPoster && <PosterBadgePreview />}
          </div>
        </div>
      )}
    </>
  );
}
function BadgeImageFolder() {
  const t = useT();
  const text = t.settings.badgeImages;
  const services = useSettingsServices();
  const [opening, setOpening] = useState(false);
  const folder = useLoad(async () => await services.ensureWatermarkDirectory(), "watermark");
  if (folder.error) return <p className="text-xs text-destructive">{text.createDirFailed(folder.error)}</p>;

  const openFolder = async () => {
    setOpening(true);
    try {
      const result = await services.openWatermarkDirectory();
      if (result?.message) {
        if (result.unsupported) toast.info(result.message, { id: "watermark" });
        else toast.success(result.message, { id: "watermark" });
      }
    } catch (error) {
      toast.error(text.openDirFailed(error instanceof Error ? error.message : t.common.unknownError), {
        id: "watermark",
      });
    } finally {
      setOpening(false);
    }
  };

  return (
    <div className="space-y-2 rounded-[var(--radius-quiet)] border border-border/60 bg-surface-low px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs text-muted-foreground">{text.directory}</div>
          <div className="mt-0.5 wrap-anywhere font-mono text-xs">{folder.data?.path ?? "…"}</div>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={openFolder} disabled={opening}>
          {opening ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderOpen className="h-3.5 w-3.5" />}
          {services.watermarkDirectoryActionLabel ?? text.copyServerPath}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{text.naming(BADGE_IMAGE_EXTENSION_LABEL)}</p>
      <p className="text-xs text-muted-foreground">{text.advice}</p>
    </div>
  );
}
