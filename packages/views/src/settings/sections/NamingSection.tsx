import { normalizeActorName } from "@mdcz/shared/actorAliases";
import { configurationSchema, defaultConfiguration } from "@mdcz/shared/config";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Textarea,
} from "@mdcz/ui";
import { useState } from "react";
import {
  BaseField,
  BoolField,
  EnumField,
  NumberField,
  TextField,
  toEnumOptions,
} from "../../config-form/FieldRenderer";
import { useT } from "../../i18n";
import { NamingTemplateHelp } from "../NamingTemplateHelp";
import { useSettingsSectionMode } from "../SettingsSectionModeContext";
import { SettingTopic, SettingValues } from "../SettingTopic";

import { isRecord } from "../settingsRegistry";

function TitleRepairSection() {
  return (
    <>
      <BoolField name="titleRepair.enabled" />
      <BoolField name="titleRepair.stripTrailingActors" />
    </>
  );
}
export function NamingSection() {
  const t = useT();
  const sectionMode = useSettingsSectionMode();

  return (
    <>
      {sectionMode === "public" && (
        <div className="rounded-md border border-border/70 bg-muted/50 p-3 text-xs text-muted-foreground">
          {t.settings.templatesMovedNotice}
        </div>
      )}
      <SettingTopic title={t.settings.subsections.metadata}>
        <EnumField name="naming.assetNamingMode" options={toEnumOptions(t.settings.options.assetNaming)} />
        <TextField name="naming.nfoTitleTemplate" labelAddon={<NamingTemplateHelp kind="nfoTitle" />} />
        <TitleRepairSection />
      </SettingTopic>
      <SettingTopic title={t.settings.subsections.actors}>
        <NumberField name="naming.actorNameMax" min={1} max={20} />
        <TextField name="naming.actorNameMore" />
        <BoolField name="naming.actorFallbackToStudio" />
        <ActorAliasesField />
      </SettingTopic>
      <SettingTopic title={t.settings.subsections.filenames}>
        <EnumField name="naming.partStyle" options={toEnumOptions(t.settings.options.partStyle)} />
        <SettingValues>
          <NumberField name="naming.folderNameMax" min={10} max={255} />
          <NumberField name="naming.fileNameMax" min={10} max={255} />
          <TextField name="naming.cnwordStyle" />
          <TextField name="naming.umrStyle" />
          <TextField name="naming.leakStyle" />
          <TextField name="naming.uncensoredStyle" />
        </SettingValues>
      </SettingTopic>
    </>
  );
}

function ActorAliasesField() {
  const t = useT();
  const [draft, setDraft] = useState<{ original?: string; name: string; aliases: string; snapshot: string } | null>(
    null,
  );
  const [error, setError] = useState("");
  return (
    <BaseField name="personSync.actorAliases" layout="vertical" commitMode="immediate">
      {(field) => {
        const groups = isRecord(field.value) ? (field.value as Record<string, string[]>) : {};
        const open = (name?: string) => {
          setError("");
          setDraft({
            original: name,
            name: name ?? "",
            aliases: name ? groups[name].join("\n") : "",
            snapshot: JSON.stringify(groups),
          });
        };
        const save = () => {
          if (!draft) return;
          if (draft.snapshot !== JSON.stringify(groups)) {
            setError(t.settings.actorAliases.changed);
            return;
          }
          const name = draft.name.trim();
          if (!name) {
            setError(t.settings.configValidation.issues.actorCanonicalNameEmpty ?? "actorCanonicalNameEmpty");
            return;
          }
          if (
            Object.keys(groups).some(
              (key) => key !== draft.original && normalizeActorName(key) === normalizeActorName(name),
            )
          ) {
            setError(t.settings.actorAliases.nameConflict);
            return;
          }
          const aliases = draft.aliases
            .split(/[,，\r\n]+/u)
            .map((alias) => alias.trim())
            .filter(Boolean);
          const next = Object.fromEntries([
            ...Object.entries(groups).filter(([key]) => key !== draft.original),
            [name, aliases],
          ]);
          const result = configurationSchema.safeParse({
            ...defaultConfiguration,
            personSync: { ...defaultConfiguration.personSync, actorAliases: next },
          });
          if (!result.success) {
            const issue = result.error.issues[0].message;
            setError(
              t.settings.configValidation.issues[issue as keyof typeof t.settings.configValidation.issues] ?? issue,
            );
            return;
          }
          field.onChange(result.data.personSync.actorAliases);
          setDraft(null);
        };
        return (
          <div className="space-y-2">
            {Object.entries(groups).length === 0 ? (
              <p className="text-xs text-muted-foreground">{t.settings.actorAliases.empty}</p>
            ) : null}
            {Object.entries(groups).map(([name, aliases]) => (
              <div key={name} className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
                <div className="min-w-0 flex-1">
                  <strong>{name}</strong>
                  <p className="break-words text-xs text-muted-foreground">{aliases.join(" / ")}</p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`${t.settings.actorAliases.edit} ${name}`}
                  onClick={() => open(name)}
                >
                  {t.settings.actorAliases.edit}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`${t.settings.actorAliases.remove} ${name}`}
                  onClick={() =>
                    field.onChange(Object.fromEntries(Object.entries(groups).filter(([key]) => key !== name)))
                  }
                >
                  {t.settings.actorAliases.remove}
                </Button>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={() => open()}>
              {t.settings.actorAliases.add}
            </Button>
            <Dialog
              open={draft !== null}
              onOpenChange={(open) => {
                if (!open) setDraft(null);
              }}
            >
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>
                    {draft?.original ? t.settings.actorAliases.edit : t.settings.actorAliases.add}
                  </DialogTitle>
                </DialogHeader>
                <div className="space-y-3">
                  <Label htmlFor="actor-alias-name">{t.settings.actorAliases.name}</Label>
                  <Input
                    id="actor-alias-name"
                    value={draft?.name ?? ""}
                    onChange={(event) => {
                      setError("");
                      setDraft((current) => current && { ...current, name: event.target.value });
                    }}
                  />
                  <Label htmlFor="actor-alias-values">{t.settings.actorAliases.aliases}</Label>
                  <Textarea
                    id="actor-alias-values"
                    value={draft?.aliases ?? ""}
                    onChange={(event) => {
                      setError("");
                      setDraft((current) => current && { ...current, aliases: event.target.value });
                    }}
                  />
                  <p className="text-xs text-muted-foreground">{t.settings.actorAliases.aliasesHint}</p>
                  {error ? (
                    <p role="alert" className="text-xs text-destructive">
                      {error}
                    </p>
                  ) : null}
                </div>
                <DialogFooter>
                  <Button type="button" variant="outline" onClick={() => setDraft(null)}>
                    {t.common.cancel}
                  </Button>
                  <Button type="button" onClick={save}>
                    {t.common.save}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        );
      }}
    </BaseField>
  );
}
