import { TRANSLATION_FIELD_OPTIONS } from "@mdcz/shared/config";
import { TRANSLATION_TARGET_OPTIONS } from "@mdcz/shared/enums";
import { fitLlmChoices, type LlmReasoning, type LlmServiceType, llmServiceChoices } from "@mdcz/shared/llm";
import { Button, FormControl, Switch } from "@mdcz/ui";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { type FieldValues, useFormContext, useWatch } from "react-hook-form";
import {
  BaseField,
  ChipArrayFieldWrapper,
  EnumField,
  NumberField,
  PromptFieldWrapper,
  SecretField,
  TextField,
  toEnumOptions,
  UrlField,
} from "../../config-form/FieldRenderer";
import { useT } from "../../i18n";
import { useOptionalSettingsSearch } from "../SettingsSearchContext";
import { useSettingsNotifier, useSettingsServices } from "../SettingsServices";
import { SettingTopic, SettingValues } from "../SettingTopic";
import { shouldMountConditionalSettings } from "../sectionVisibility";

const LANGUAGE_OPTIONS = [...TRANSLATION_TARGET_OPTIONS];
const LLM_PROVIDER_FIELDS = ["translate.llmReasoning", "translate.llmOutputFormat"] as const;

export function TranslateSection() {
  const t = useT();
  const services = useSettingsServices();
  const notifier = useSettingsNotifier();
  const [testing, setTesting] = useState(false);
  const form = useFormContext<FieldValues>();
  const search = useOptionalSettingsSearch();
  const engine = useWatch({ control: form.control, name: "translate.engine" });
  const serviceType = useWatch({ control: form.control, name: "translate.llmServiceType" });
  const choices = llmServiceChoices(serviceType ?? "openai-compatible");
  const baiduService = useWatch({ control: form.control, name: "translate.baiduService" });
  const isLLM = engine === "openai";
  const aiNumberFallback = useWatch({ control: form.control, name: "scrape.aiNumberFallback" });

  const handleTestTranslation = async () => {
    const input = {
      engine,
      targetLanguage: form.getValues("translate.targetLanguage"),
      deeplApiKey: String(form.getValues("translate.deeplApiKey") ?? ""),
      baiduService: form.getValues("translate.baiduService") ?? "general",
      baiduAppId: String(form.getValues("translate.baiduAppId") ?? ""),
      baiduSecretKey: String(form.getValues("translate.baiduSecretKey") ?? ""),
      baiduApiKey: String(form.getValues("translate.baiduApiKey") ?? ""),
      llmModelName: String(form.getValues("translate.llmModelName") ?? ""),
      llmApiKey: String(form.getValues("translate.llmApiKey") ?? ""),
      llmBaseUrl: String(form.getValues("translate.llmBaseUrl") ?? ""),
      llmApiFormat: form.getValues("translate.llmApiFormat") ?? "responses",
      llmServiceType: form.getValues("translate.llmServiceType") ?? "openai-compatible",
      llmSystemPrompt: String(form.getValues("translate.llmSystemPrompt") ?? ""),
      llmPrompt: String(form.getValues("translate.llmPrompt") ?? ""),
      llmTemperature: form.getValues("translate.llmTemperature"),
      llmReasoning: form.getValues("translate.llmReasoning") ?? "default",
      llmOutputFormat: form.getValues("translate.llmOutputFormat") ?? "none",
      llmTimeout: Number(form.getValues("translate.llmTimeout") ?? 120),
      llmMaxRetries: Number(form.getValues("translate.llmMaxRetries") ?? 3),
      llmMaxRequestsPerSecond: Number(form.getValues("translate.llmMaxRequestsPerSecond") ?? 1),
    };

    setTesting(true);
    try {
      const result = await services.testTranslation(input);
      const text = t.settings.translationTest;
      if (result.status === "ok") notifier.success(text.ok(result.sample ?? ""));
      else if (result.status === "failed") notifier.error(`${text.failed}: ${result.error}`);
      else notifier.error(text[result.status]);
    } catch (error) {
      notifier.error(t.settings.testFailed(error instanceof Error ? error.message : t.common.unknownError));
    } finally {
      setTesting(false);
    }
  };

  return (
    <>
      <SettingTopic title={t.settings.subsections.translation}>
        <BaseField name="translate.enableTranslation">
          {(field) => (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={handleTestTranslation}
                disabled={testing}
              >
                {testing ? (
                  <>
                    <Loader2 className="h-3 w-3 mr-1 animate-spin" /> {t.settings.verifying}
                  </>
                ) : (
                  t.settings.verifyTranslation
                )}
              </Button>
              <FormControl>
                <Switch checked={Boolean(field.value)} onCheckedChange={field.onChange} />
              </FormControl>
            </div>
          )}
        </BaseField>
        <ChipArrayFieldWrapper
          name="translate.fields"
          options={TRANSLATION_FIELD_OPTIONS.map((value) => ({ value, label: t.settings.translateFields[value] }))}
        />
        <EnumField name="translate.engine" options={toEnumOptions(t.settings.options.translateEngine)} />
        {shouldMountConditionalSettings(engine === "deepl", search) && <SecretField name="translate.deeplApiKey" />}
        {shouldMountConditionalSettings(engine === "baidu", search) && (
          <>
            <EnumField name="translate.baiduService" options={toEnumOptions(t.settings.options.baiduService)} />
            <TextField name="translate.baiduAppId" />
            {shouldMountConditionalSettings(baiduService !== "llm", search) && (
              <SecretField name="translate.baiduSecretKey" />
            )}
            {shouldMountConditionalSettings(baiduService === "llm", search) && (
              <SecretField name="translate.baiduApiKey" />
            )}
          </>
        )}
        <EnumField name="translate.targetLanguage" options={LANGUAGE_OPTIONS} />
        <NumberField name="translate.untranslatedJapaneseRunLength" min={1} />
      </SettingTopic>
      {shouldMountConditionalSettings(isLLM || aiNumberFallback, search) && (
        <>
          <SettingTopic title={t.settings.subsections.model}>
            <TextField name="translate.llmModelName" />
            {shouldMountConditionalSettings(isLLM, search) && <TextField name="translate.llmFallbackModelName" />}
            <SecretField name="translate.llmApiKey" />
            <UrlField name="translate.llmBaseUrl" />
            {serviceType === "openai-compatible" && (
              <EnumField name="translate.llmApiFormat" options={toEnumOptions(t.settings.options.llmApiFormat)} />
            )}
            <EnumField
              name="translate.llmServiceType"
              options={toEnumOptions(t.settings.options.llmServiceType)}
              bundlePaths={LLM_PROVIDER_FIELDS}
              onBeforeChange={(next) => {
                const reasoning = form.getValues("translate.llmReasoning");
                const outputFormat = form.getValues("translate.llmOutputFormat");
                const fitted = fitLlmChoices(next as LlmServiceType, reasoning, outputFormat);
                if (fitted.reasoning !== reasoning)
                  form.setValue("translate.llmReasoning", fitted.reasoning, { shouldDirty: true });
                if (fitted.outputFormat !== outputFormat)
                  form.setValue("translate.llmOutputFormat", fitted.outputFormat, { shouldDirty: true });
              }}
            />
          </SettingTopic>

          <SettingTopic title={t.settings.subsections.prompts}>
            <PromptFieldWrapper name="translate.llmSystemPrompt" />
            <PromptFieldWrapper name="translate.llmPrompt" />
            <PromptFieldWrapper name="translate.llmNumberRecognitionPrompt" showReset />
          </SettingTopic>

          <SettingTopic title={t.settings.subsections.parameters}>
            <SettingValues>
              <NumberField name="translate.llmTemperature" min={0} max={2} step={0.1} optional />
              <EnumField
                name="translate.llmReasoning"
                description={
                  t.settingsFields.llmReasoningDescription[
                    serviceType === "google" || serviceType === "deepseek"
                      ? (serviceType as "google" | "deepseek")
                      : "default"
                  ]
                }
                options={toEnumOptions(
                  serviceType === "deepseek"
                    ? t.settings.options.llmReasoningDeepseek
                    : t.settings.options.llmReasoning,
                ).filter(({ value }) => choices.reasoning.includes(value as LlmReasoning))}
              />
              <EnumField
                name="translate.llmOutputFormat"
                options={choices.outputFormat.map((value) => ({
                  value,
                  label: t.settings.options.llmOutputFormat[value],
                }))}
              />
              <NumberField name="translate.llmTimeout" min={1} max={300} />
              <NumberField name="translate.llmMaxRetries" min={1} max={20} />
              <NumberField name="translate.llmMaxRequestsPerSecond" min={1} max={100} />
            </SettingValues>
          </SettingTopic>
        </>
      )}
    </>
  );
}
