import { NFO_FIELD_OPTIONS } from "@mdcz/shared/config";
import { type FieldValues, useFormContext, useWatch } from "react-hook-form";
import { BoolField, ChipArrayFieldWrapper, EnumField, toEnumOptions } from "../../config-form/FieldRenderer";
import { useT } from "../../i18n";
import { useOptionalSettingsSearch } from "../SettingsSearchContext";
import { SettingValues } from "../SettingTopic";
import { shouldMountConditionalSettings } from "../sectionVisibility";
import { WatermarkSettings } from "../WatermarkSettings";

const assets = ["Thumb", "Poster", "Fanart", "SceneImages", "Trailer"] as const;
export function AssetDownloadsSection() {
  const search = useOptionalSettingsSearch();
  const enabled = useWatch({ name: assets.map((asset) => `download.download${asset}`) });
  return (
    <>
      {assets.map((asset, index) => (
        <SettingValues key={asset}>
          <BoolField name={`download.download${asset}`} />
          {shouldMountConditionalSettings(Boolean(enabled[index]), search) && (
            <BoolField name={`download.keep${asset}`} />
          )}
        </SettingValues>
      ))}
      <WatermarkSettings />
    </>
  );
}
export function NfoSection() {
  const t = useT();
  const search = useOptionalSettingsSearch();
  const form = useFormContext<FieldValues>();
  const generateNfo = Boolean(form.watch("download.generateNfo"));

  return (
    <>
      <BoolField name="download.generateNfo" />
      {shouldMountConditionalSettings(generateNfo, search) && (
        <>
          <EnumField name="download.nfoNaming" options={toEnumOptions(t.settings.options.nfoNaming)} />
          <ChipArrayFieldWrapper
            name="download.nfoIgnoreFields"
            options={NFO_FIELD_OPTIONS.map((value) => ({
              value,
              label: t.settings.nfoFieldOption(value, t.settings.nfoFields[value]),
            }))}
            showBulkActions
          />
        </>
      )}
    </>
  );
}
