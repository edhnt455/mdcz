import { type Configuration, NOTIFICATION_CHANNELS, notificationsSchema } from "@mdcz/shared/config";
import { toErrorMessage } from "@mdcz/shared/error";
import { Button, Input } from "@mdcz/ui";
import { Loader2, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { type FieldValues, useFormContext } from "react-hook-form";
import {
  BaseField,
  BoolField,
  ChipArrayFieldWrapper,
  NumberField,
  SecretField,
  TextField,
  UrlField,
} from "../../config-form/FieldRenderer";
import { useT } from "../../i18n";
import { type SettingsIntegrationServices, useSettingsNotifier, useSettingsServices } from "../SettingsServices";

export function NotificationsSection() {
  const t = useT();
  const services = useSettingsServices();
  const notifier = useSettingsNotifier();
  const form = useFormContext<FieldValues>();
  const [testing, setTesting] = useState(false);

  const integrations = services.integrations;
  const handleTestNotification = async ({ testNotification }: SettingsIntegrationServices) => {
    const settings = Object.fromEntries(
      Object.keys(notificationsSchema.shape).map((key) => [key, form.getValues(`notifications.${key}`)]),
    ) as Configuration["notifications"];
    setTesting(true);
    try {
      await testNotification(settings);
      notifier.success(t.settings.integrations.testSent);
    } catch (error) {
      notifier.error(t.settings.testFailed(toErrorMessage(error)));
    } finally {
      setTesting(false);
    }
  };

  return (
    <>
      <UrlField name="notifications.webhookUrl" />
      <SecretField name="notifications.webhookSecret" />
      <ChipArrayFieldWrapper
        name="notifications.channels"
        options={NOTIFICATION_CHANNELS.map((value) => ({ value, label: t.settings.notificationChannels[value] }))}
      />
      <SecretField name="notifications.telegramBotToken" />
      <TextField name="notifications.telegramChatId" />
      <UrlField name="notifications.barkUrl" placeholder="https://api.day.app/..." />
      <UrlField name="notifications.ntfyUrl" placeholder="https://ntfy.sh/..." />
      <SecretField name="notifications.ntfyToken" />
      {integrations ? (
        <div className="flex justify-end py-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            disabled={testing}
            onClick={() => void handleTestNotification(integrations)}
          >
            {testing ? (
              <>
                <Loader2 className="mr-1 h-3 w-3 animate-spin" /> {t.settings.integrations.sendingTest}
              </>
            ) : (
              t.settings.integrations.sendTest
            )}
          </Button>
        </div>
      ) : null}
      <BoolField name="notifications.dailyDigest" />
      <NumberField name="notifications.digestHour" min={0} max={23} />
    </>
  );
}

/** qBittorrent polling; the status line shows whether the settings as saved actually work. */
export function QbittorrentSection({ status }: { status: ReactNode }) {
  return (
    <>
      <UrlField name="automation.qbittorrent.url" placeholder="http://qbittorrent:8080" />
      <SecretField name="automation.qbittorrent.apiKey" />
      <TextField name="automation.qbittorrent.username" />
      <SecretField name="automation.qbittorrent.password" />
      <TextField name="automation.qbittorrent.category" />
      {status}
    </>
  );
}

export function PathMappingsField() {
  const t = useT();
  return (
    <BaseField name="automation.pathMappings" layout="vertical" commitMode="debounce">
      {(field) => {
        const mappings = Array.isArray(field.value) ? (field.value as Array<{ from: string; to: string }>) : [];
        const update = (next: Array<{ from: string; to: string }>) => field.onChange(next);
        return (
          <div className="space-y-2">
            {mappings.map((mapping, index) => (
              <div key={index} className="flex items-center gap-2">
                <Input
                  aria-label={t.settings.pathMappings.from}
                  placeholder={t.settings.pathMappings.fromPlaceholder}
                  value={mapping.from}
                  onChange={(event) =>
                    update(mappings.map((row, at) => (at === index ? { ...row, from: event.target.value } : row)))
                  }
                />
                <span className="text-muted-foreground">→</span>
                <Input
                  aria-label={t.settings.pathMappings.to}
                  placeholder={t.settings.pathMappings.toPlaceholder}
                  value={mapping.to}
                  onChange={(event) =>
                    update(mappings.map((row, at) => (at === index ? { ...row, to: event.target.value } : row)))
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t.settings.pathMappings.remove}
                  onClick={() => update(mappings.filter((_row, at) => at !== index))}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => update([...mappings, { from: "", to: "" }])}
            >
              {t.settings.pathMappings.add}
            </Button>
          </div>
        );
      }}
    </BaseField>
  );
}
