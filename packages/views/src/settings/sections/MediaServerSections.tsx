import { ACTOR_IMAGE_SOURCE_OPTIONS, ACTOR_OVERVIEW_SOURCE_OPTIONS } from "@mdcz/shared/actorSource";
import { Button } from "@mdcz/ui";
import { useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { BoolField, OrderedListField, SecretField, TextField, UrlField } from "../../config-form/FieldRenderer";
import { useT } from "../../i18n";
import {
  describeFirstDiagnosticBlocker,
  PERSON_SERVER_NAMES,
  type PersonServer,
} from "../../tools/details/PersonMediaLibraryDetail";
import { useSettingsSearch } from "../SettingsSearchContext";
import { useSettingsServices } from "../SettingsServices";
import { Subsection } from "../Subsection";
import { EmbyDeletionPanel } from "./EmbyDeletionPanel";

function ConnectionTest({ server }: { server: PersonServer }) {
  const t = useT();
  const services = useSettingsServices();
  const search = useSettingsSearch();
  const { getValues, control } = useFormContext();
  const [url, apiKey] = useWatch({ control, name: [`${server}.url`, `${server}.apiKey`] });
  const [pending, setPending] = useState(false);
  if (
    search.hasActiveFilters &&
    !["url", "apiKey", "userId", "useProxy"].some((key) => search.isFieldVisible(`${server}.${key}`))
  )
    return null;

  async function check() {
    setPending(true);
    const name = PERSON_SERVER_NAMES[server];
    try {
      const result = await services.testMediaServer({
        server,
        url: url.trim(),
        apiKey,
        userId: getValues(`${server}.userId`),
        useProxy: getValues(`${server}.useProxy`),
      });
      if (!result.success) {
        toast.error(`${name} · ${describeFirstDiagnosticBlocker(t, server, result) ?? t.tools.testFailed}`);
        return;
      }
      toast.success(
        [name, t.tools.testSuccess, result.serverInfo?.serverName, result.serverInfo?.version]
          .filter(Boolean)
          .join(" · "),
      );
    } catch (error) {
      toast.error(`${name} · ${error instanceof Error ? error.message : t.tools.testFailed}`);
    } finally {
      setPending(false);
    }
  }
  return (
    <Button type="button" variant="secondary" onClick={check} disabled={pending || !url?.trim() || !apiKey?.trim()}>
      {pending ? t.tools.checkingConnection : t.tools.runConnectionCheck}
    </Button>
  );
}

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
        <ConnectionTest server="jellyfin" />
        <BoolField name="jellyfin.lockOverviewAfterSync" />
        <BoolField name="jellyfin.notifyAfterPublish" />
      </Subsection>
      <Subsection title="Emby" className="mb-6 last:mb-0">
        <UrlField name="emby.url" />
        <SecretField name="emby.apiKey" />
        <TextField name="emby.userId" />
        <BoolField name="emby.useProxy" />
        <ConnectionTest server="emby" />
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
