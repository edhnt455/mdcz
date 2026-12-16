import { ACTOR_IMAGE_SOURCE_OPTIONS, ACTOR_OVERVIEW_SOURCE_OPTIONS } from "@mdcz/shared/actorSource";
import { Button } from "@mdcz/ui";
import { BoolField, OrderedListField, SecretField, TextField, UrlField } from "../../config-form/FieldRenderer";
import { useT } from "../../i18n";
import { useSettingsSearch } from "../SettingsSearchContext";
import { useSettingsServices } from "../SettingsServices";
import { Subsection } from "../Subsection";
import { EmbyDeletionPanel } from "./EmbyDeletionPanel";

export function MediaServerSection() {
  const t = useT();
  const services = useSettingsServices();
  const search = useSettingsSearch();
  return (
    <>
      <Subsection title="Jellyfin" className="mb-6 last:mb-0">
        <UrlField name="jellyfin.url" />
        <SecretField name="jellyfin.apiKey" />
        <TextField name="jellyfin.userId" />
        <BoolField name="jellyfin.useProxy" />
        <BoolField name="jellyfin.lockOverviewAfterSync" />
        <BoolField name="jellyfin.notifyAfterPublish" />
      </Subsection>
      <Subsection title="Emby" className="mb-6 last:mb-0">
        <UrlField name="emby.url" />
        <SecretField name="emby.apiKey" />
        <TextField name="emby.userId" />
        <BoolField name="emby.useProxy" />
        <BoolField name="emby.notifyAfterPublish" />
        <BoolField name="emby.autoSyncActorPhotos" />
        <TextField name="emby.actorPhotoDailySyncTime" />
        {services.openActorPhotoSync && (
          <Button type="button" variant="secondary" onClick={services.openActorPhotoSync}>
            {t.tools.autoPhotoSync.open}
          </Button>
        )}
        {services.embyDeletion && !search.hasActiveFilters ? (
          <EmbyDeletionPanel service={services.embyDeletion} />
        ) : null}
      </Subsection>
      <Subsection
        title={t.settings.subsections.sharedPersonSources}
        description={t.settings.subsections.sharedPersonSourcesHint}
        className="mb-6 last:mb-0"
      >
        <OrderedListField
          name="personSync.personOverviewSources"
          options={ACTOR_OVERVIEW_SOURCE_OPTIONS.map((value) => ({
            value,
            label: t.settings.options.actorSource[value],
          }))}
        />
        <OrderedListField
          name="personSync.personImageSources"
          options={ACTOR_IMAGE_SOURCE_OPTIONS.map((value) => ({ value, label: t.settings.options.actorSource[value] }))}
        />
      </Subsection>
    </>
  );
}
