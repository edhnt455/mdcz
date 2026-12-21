import { defaultConfiguration } from "@mdcz/shared/config";
import type { AppPreviewPosterBadgesInput } from "@mdcz/shared/serverDtos";
import { FIELD_REGISTRY } from "@mdcz/shared/settingsRegistry";
import { OrderedSiteFieldEditor, ServerPathField } from "@mdcz/views/config-form";
import {
  AdvancedSettingsFooterContent,
  AssetDownloadsSection,
  type FieldAnchor,
  FilenameFilteringSection,
  flattenConfig,
  NamingSection,
  NetworkTopLevelSection,
  NfoSection,
  PathsSection,
  PathsTopLevelSection,
  ScrapePacingSection,
  SectionAnchor,
  SettingsEditor,
  SettingsEditorAutosaveProvider,
  SettingsPage,
  SettingsSectionModeProvider,
  type SettingsServices,
  SettingsServicesProvider,
  SitesTopLevelSection,
  TranslateTopLevelSection,
} from "@mdcz/views/settings";
import { WatermarkSettings } from "@mdcz/views/settings/WatermarkSettings";
import { type ComponentProps, type ReactNode, useMemo } from "react";
import { type FieldValues, FormProvider, useForm } from "react-hook-form";
import { expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

const noop = vi.fn();

test("saves and disables automatic duplicate source deletion from settings", async () => {
  const saveConfig = vi.fn(async () => undefined);
  const screen = await render(
    <FormHarness values={defaultConfiguration} services={createSettingsServices({ saveConfig })}>
      <ScrapePacingSection />
    </FormHarness>,
  );
  const toggle = screen.getByRole("switch", { name: "自动处理重复版本" });
  await expect.element(toggle).not.toBeChecked();
  await toggle.click();
  await expect.poll(() => saveConfig.mock.calls).toContainEqual([{ scrape: { autoResolveDuplicates: true } }]);
  await toggle.click();
  await expect.poll(() => saveConfig.mock.calls).toContainEqual([{ scrape: { autoResolveDuplicates: false } }]);
});

test("edits actor aliases with validation and saves the complete mapping", async () => {
  const saveConfig = vi.fn(async () => undefined);
  const values = {
    ...defaultConfiguration,
    personSync: { ...defaultConfiguration.personSync, actorAliases: { "Actor A": ["Old Name"], "Actor B": ["Other"] } },
  };
  const screen = await render(
    <FormHarness values={values} services={createSettingsServices({ saveConfig })}>
      <NamingSection />
    </FormHarness>,
  );
  await screen.getByRole("button", { name: "编辑 Actor A" }).click();
  const dialog = screen.getByRole("dialog");
  await dialog.getByLabelText("规范名称").fill("Actor B");
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect.element(dialog.getByRole("alert")).toHaveTextContent("规范名称与其他组冲突");
  expect(saveConfig).not.toHaveBeenCalled();
  await dialog.getByLabelText("规范名称").fill("Actor C");
  await dialog.getByLabelText("别名", { exact: true }).fill("Old Name\nNew Name");
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect
    .poll(() => saveConfig.mock.calls)
    .toContainEqual([{ personSync: { actorAliases: { "Actor B": ["Other"], "Actor C": ["Old Name", "New Name"] } } }]);
  await screen.getByRole("button", { name: "删除 Actor B" }).click();
  await expect
    .poll(() => saveConfig.mock.calls)
    .toContainEqual([{ personSync: { actorAliases: { "Actor C": ["Old Name", "New Name"] } } }]);
  await screen.getByRole("button", { name: "添加别名组" }).click();
  await screen.getByRole("dialog").getByLabelText("规范名称").fill("Actor D");
  await screen.getByRole("dialog").getByRole("button", { name: "保存" }).click();
  await expect.element(screen.getByRole("dialog").getByRole("alert")).toBeVisible();
  await screen.getByRole("dialog").getByLabelText("别名", { exact: true }).fill("Old Name");
  await screen.getByRole("dialog").getByRole("button", { name: "保存" }).click();
  await expect.element(screen.getByRole("dialog").getByRole("alert")).toBeVisible();
  await screen.getByRole("dialog").getByLabelText("别名", { exact: true }).fill("Alternative Name");
  await screen.getByRole("dialog").getByRole("button", { name: "保存" }).click();
  await expect
    .poll(() => saveConfig.mock.calls)
    .toContainEqual([
      { personSync: { actorAliases: { "Actor C": ["Old Name", "New Name"], "Actor D": ["Alternative Name"] } } },
    ]);
  await screen.getByRole("button", { name: "删除 Actor C" }).click();
  await expect
    .poll(() => saveConfig.mock.calls)
    .toContainEqual([{ personSync: { actorAliases: { "Actor D": ["Alternative Name"] } } }]);
  await screen.getByRole("button", { name: "删除 Actor D" }).click();
  await expect.poll(() => saveConfig.mock.calls).toContainEqual([{ personSync: { actorAliases: {} } }]);
});

const baseSettingsServices = {
  testMediaServer: vi.fn(async () => ({ success: true, steps: [] })),
  checkCookies: vi.fn(async () => ({ results: [] })),
  decrementInFlightSaves: vi.fn(),
  previewPosterBadges: vi.fn(async () => "data:image/png;base64,"),
  ensureWatermarkDirectory: vi.fn(async () => ({ path: "" })),
  getInFlightSaves: vi.fn(() => 0),
  incrementInFlightSaves: vi.fn(),
  listCrawlerSites: vi.fn(async () => ({ sites: [] })),
  openWatermarkDirectory: vi.fn(async () => undefined),
  probeSiteConnectivity: vi.fn(async () => ({ ok: true, latencyMs: 0, status: 200 })),
  resetConfig: vi.fn(async () => undefined),
  saveConfig: vi.fn(async () => undefined),
  testTranslation: vi.fn(async () => ({ status: "ok" as const, sample: "" })),
} satisfies SettingsServices;

const createSettingsServices = (overrides: Partial<SettingsServices> = {}): SettingsServices => ({
  ...baseSettingsServices,
  ...overrides,
});

const settingsNotifier = {
  error: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
};

function FormHarness({
  children,
  services = baseSettingsServices,
  values = {},
  defaultValues = values,
}: {
  children?: ReactNode;
  services?: SettingsServices;
  values?: Record<string, unknown>;
  defaultValues?: Record<string, unknown>;
}) {
  const flatValues = useMemo(() => flattenConfig(values), [values]);
  const flatDefaults = useMemo(() => flattenConfig(defaultValues), [defaultValues]);
  const form = useForm<FieldValues>({ defaultValues: flatValues });

  return (
    <SettingsServicesProvider notifier={settingsNotifier} services={services}>
      <FormProvider {...(form as ComponentProps<typeof FormProvider>)}>
        <SettingsEditorAutosaveProvider savedValues={flatValues} defaultValues={flatDefaults} defaultValuesReady>
          {children}
        </SettingsEditorAutosaveProvider>
      </FormProvider>
    </SettingsServicesProvider>
  );
}

function SettingsSurfaceHarness({
  engine = "openai",
  baiduService = "general",
  initialSection,
}: {
  engine?: "openai" | "deepl" | "baidu";
  baiduService?: "general" | "llm";
  initialSection?: FieldAnchor;
}) {
  const configuration = useMemo(
    () => ({
      ...defaultConfiguration,
      translate: { ...defaultConfiguration.translate, engine, baiduService },
      download: {
        ...defaultConfiguration.download,
        downloadPoster: true,
        generateNfo: true,
        tagBadges: true,
        tagBadgeLook: "image" as const,
      },
      titleRepair: {
        ...defaultConfiguration.titleRepair,
        enabled: true,
      },
    }),
    [engine, baiduService],
  );

  return (
    <div>
      {/* Component tests run without the web app's Tailwind stylesheet. */}
      <style>{`[data-settings-scroll] {height: 420px; overflow-y: auto;}`}</style>
      <SettingsServicesProvider notifier={settingsNotifier} services={baseSettingsServices}>
        <SettingsEditor
          data={configuration}
          initialSection={initialSection}
          defaultConfig={configuration}
          defaultConfigReady
          profiles={["default"]}
          activeProfile="default"
          onSwitchProfile={noop}
          onCreateProfile={noop}
          onDeleteProfile={noop}
          onResetConfig={noop}
          onExportProfile={noop}
          onImportProfile={noop}
        />
      </SettingsServicesProvider>
    </div>
  );
}

test("settings categories preserve fields and search across sections", async () => {
  const screen = await render(<SettingsSurfaceHarness />);
  const navigation = screen.getByRole("navigation", { name: "设置分类" });
  await expect
    .element(navigation.getByRole("button", { name: "路径", exact: true }))
    .toHaveAttribute("aria-current", "location");
  await expect.element(screen.getByRole("region", { name: "路径", exact: true })).toBeVisible();
  await expect.element(screen.getByRole("region", { name: "网络连接", exact: true })).toBeVisible();
  await expect.element(navigation.getByRole("button", { name: "集成", exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "显示高级设置" }).click();

  const expectedFields = FIELD_REGISTRY.filter((entry) => entry.visibility !== "hidden").map((entry) => entry.key);
  const renderedFields = new Set(
    Array.from(
      screen.container.querySelectorAll<HTMLElement>("[data-field-name]"),
      (element) => element.dataset.fieldName,
    ).filter((key): key is string => Boolean(key)),
  );

  await screen.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "站点", exact: true }).click();

  for (const [javdbUrl, javbusUrl, javdbLink, javbusLink] of [
    ["localhost:8080", "ftp://example.com", "https://javdb.com", "https://www.javbus.com"],
    ["http://localhost:8082", "http://localhost:8081", "http://localhost:8082", "http://localhost:8081"],
  ]) {
    await screen.getByPlaceholder("https://javdb.com", { exact: true }).fill(javdbUrl);
    await screen.getByPlaceholder("https://www.javbus.com", { exact: true }).fill(javbusUrl);
    await expect.element(screen.getByRole("link", { name: javdbLink, exact: true })).toBeVisible();
    await expect.element(screen.getByRole("link", { name: javbusLink, exact: true })).toBeVisible();
    await expect.element(screen.getByRole("checkbox", { name: "official", exact: true })).toBeVisible();
    expect(screen.container.querySelector('a[href="https://s1s1s1.com"]')).toBeNull();
  }
  await navigation.getByRole("button", { name: "网络连接", exact: true }).click();
  const search = screen.getByPlaceholder("搜索设置");
  await search.fill("代理");
  await expect.element(navigation).not.toBeInTheDocument();
  await expect.element(screen.getByRole("region", { name: "网络连接", exact: true })).toBeVisible();
  await search.fill("每日头像补查时间");
  const dailyTime = screen.getByRole("textbox", { name: "每日头像补查时间", exact: true });
  await expect.element(dailyTime).toHaveValue("");
  await dailyTime.fill("03:00");
  await search.click();
  await expect
    .poll(() => baseSettingsServices.saveConfig.mock.calls)
    .toContainEqual([{ emby: { actorPhotoDailySyncTime: "03:00" } }]);
  await dailyTime.fill("");
  await search.click();
  await expect
    .poll(() => baseSettingsServices.saveConfig.mock.calls)
    .toContainEqual([{ emby: { actorPhotoDailySyncTime: "" } }]);
  await search.fill("未翻译判定连续日文字符数");
  const japaneseThreshold = screen.getByRole("spinbutton", { name: "未翻译判定连续日文字符数", exact: true });
  await expect.element(japaneseThreshold).toHaveValue(5);
  await japaneseThreshold.fill("7");
  await search.click();
  await expect
    .poll(() => baseSettingsServices.saveConfig.mock.calls)
    .toContainEqual([{ translate: { untranslatedJapaneseRunLength: 7 } }]);
  await search.fill("no-matching-mdcz-option");
  await expect.element(screen.getByText("没有匹配的设置")).toBeVisible();
  await screen.getByRole("button", { name: "清空搜索" }).click();
  await expect
    .element(navigation.getByRole("button", { name: "网络连接", exact: true }))
    .toHaveAttribute("aria-current", "location");
  await expect
    .element(screen.getByPlaceholder("https://javdb.com", { exact: true }))
    .toHaveValue("http://localhost:8082");
  await navigation.getByRole("button", { name: "高级设置", exact: true }).click();
  await expect.element(screen.getByRole("region", { name: "高级设置", exact: true })).toBeVisible();
  const timeout = screen.getByRole("spinbutton", { name: "单站超时（秒）" });
  await expect.element(timeout).toHaveValue(defaultConfiguration.aggregation.perCrawlerTimeoutMs / 1000);
  await timeout.fill("7.5");
  await search.click();
  await expect
    .poll(() => baseSettingsServices.saveConfig.mock.calls)
    .toContainEqual([{ aggregation: { perCrawlerTimeoutMs: 7500 } }]);
  await screen.getByRole("button", { name: "隐藏高级设置" }).click();
  await expect
    .element(navigation.getByRole("button", { name: "路径", exact: true }))
    .toHaveAttribute("aria-current", "location");
  await screen.unmount();
  for (const [engine, baiduService] of [
    ["deepl", "general"],
    ["baidu", "general"],
    ["baidu", "llm"],
  ] as const) {
    const variant = await render(
      <SettingsSurfaceHarness engine={engine} baiduService={baiduService} initialSection="translate" />,
    );
    await expect.element(variant.getByRole("region", { name: "翻译服务", exact: true })).toBeVisible();
    const serverNavigation = variant.getByRole("navigation", { name: "设置分类" });
    await expect
      .element(serverNavigation.getByRole("button", { name: "翻译服务", exact: true }))
      .toHaveAttribute("aria-current", "location");
    await expect.element(serverNavigation.getByRole("button", { name: "集成", exact: true })).toBeVisible();
    await expect
      .element(serverNavigation.getByRole("button", { name: "界面与快捷键", exact: true }))
      .not.toBeInTheDocument();
    await variant.getByRole("button", { name: "显示高级设置" }).click();
    for (const element of variant.container.querySelectorAll<HTMLElement>("[data-field-name]")) {
      if (element.dataset.fieldName) renderedFields.add(element.dataset.fieldName);
    }
    await variant.unmount();
  }
  expect(renderedFields).toEqual(new Set(expectedFields));
});

test("ordered fields support grouped site controls and save actor source priority", async () => {
  const screen = await render(
    <FormHarness>
      <OrderedSiteFieldEditor
        value={["dmm"]}
        options={["dmm", "dmm_tv", "javdb"]}
        onChange={noop}
        rows={[
          {
            id: "dmm_family",
            label: "DMM/FANZA 系",
            description: "官方售卖与配信源",
            checkboxState: "indeterminate",
            trailingControl: <span>日文</span>,
            chips: [
              { label: "dmm / dmm_tv", monospace: true, variant: "outline" },
              { label: "已启用 1/2", variant: "soft" },
            ],
          },
        ]}
        selectedCount={1}
        totalCount={1}
        onToggleRow={noop}
        onMoveRow={noop}
        onSelectAll={noop}
        onClearAll={noop}
      />
    </FormHarness>,
  );

  await expect.element(screen.getByText("DMM/FANZA 系")).toBeVisible();
  await expect.element(screen.getByText("官方售卖与配信源")).toBeVisible();
  await expect.element(screen.getByText("日文")).toBeVisible();
  await expect.element(screen.getByText("dmm / dmm_tv")).toBeVisible();
  await expect.element(screen.getByText("已启用 1/2")).toBeVisible();
  await expect.element(screen.getByRole("checkbox")).toHaveAttribute("aria-checked", "mixed");
  expect(screen.container.querySelector('[data-state="indeterminate"] .lucide-minus')).not.toBeNull();
  await screen.unmount();

  const settings = await render(<SettingsSurfaceHarness initialSection="mediaServer" />);
  const check = settings.getByRole("button", { name: "连接诊断" }).first();
  await expect.element(check).toBeDisabled();
  const url = settings.container.querySelector('input[name="jellyfin.url"]');
  const apiKey = settings.container.querySelector('input[name="jellyfin.apiKey"]');
  if (!url || !apiKey) throw new Error("Missing Jellyfin fields");
  await page.elementLocator(url).fill("https://example.test");
  await page.elementLocator(apiKey).fill("draft");
  await check.click();
  expect(baseSettingsServices.testMediaServer).toHaveBeenCalledWith({
    server: "jellyfin",
    url: "https://example.test",
    apiKey: "draft",
    userId: "",
    useProxy: false,
  });
  const local = settings.getByRole("checkbox", { name: "本地", exact: true });
  await expect.element(local).toBeChecked();
  await expect.element(settings.getByText("4", { exact: true })).toBeVisible();

  await settings.getByRole("button", { name: "上移 avjoho", exact: true }).click();
  await expect
    .poll(() => baseSettingsServices.saveConfig.mock.calls)
    .toContainEqual([{ personSync: { personOverviewSources: ["avjoho", "official", "avbase"] } }]);
  await expect.element(settings.getByRole("button", { name: "上移 avjoho", exact: true })).toBeDisabled();

  await local.click();
  await expect.element(local).not.toBeChecked();
  await expect
    .poll(() => baseSettingsServices.saveConfig.mock.calls)
    .toContainEqual([{ personSync: { personImageSources: ["gfriends", "official", "avbase"] } }]);
});

test("profile actions disable during changes, switch after creation and confirm deletion of inactive profiles", async () => {
  let finishCreate!: () => void;
  const pending = new Promise<void>((resolve) => {
    finishCreate = resolve;
  });
  const actions = {
    create: vi.fn(async () => pending),
    switch: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
    invalidate: vi.fn(async () => undefined),
    reset: noop,
    export: noop,
    pickImportFile: noop,
    import: noop,
  };
  const view = (loading: boolean) => (
    <SettingsPage
      services={baseSettingsServices}
      config={undefined}
      configError={null}
      defaultConfig={defaultConfiguration}
      profiles={{ profiles: ["default", "other"], active: "default" }}
      profilesLoading={loading}
      profileActions={actions}
    />
  );
  const screen = await render(view(true));
  expect(screen.container.querySelector('[aria-busy="true"]')).not.toBeNull();
  await screen.rerender(view(false));
  const trigger = screen.getByRole("button", { name: "default", exact: true });
  await trigger.click();
  await page.getByRole("button", { name: "新建配置档案" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("复制当前档案")).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("textbox").fill("clone");
  const submit = dialog.getByRole("button", { name: "创建", exact: true });
  await submit.click();
  await expect.element(submit).toBeDisabled();
  expect(actions.create).toHaveBeenCalledWith("clone", { copyFromActive: true });
  expect(actions.switch).not.toHaveBeenCalled();
  finishCreate();
  await expect.poll(() => actions.switch.mock.calls).toEqual([["clone"]]);
  await trigger.click();
  await page.getByRole("button", { name: "新建配置档案" }).click();
  await dialog.getByText("使用默认设置").click();
  await dialog.getByRole("textbox").fill("empty");
  await submit.click();
  await expect.poll(() => actions.switch.mock.calls).toEqual([["clone"], ["empty"]]);
  expect(actions.create).toHaveBeenCalledWith("empty", { copyFromActive: false });
  await trigger.click();
  await expect.element(page.getByRole("button", { name: "删除配置档案 default" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "删除配置档案 other" }).click();
  expect(actions.delete).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "删除", exact: true }).click();
  expect(actions.delete).toHaveBeenCalledWith("other");
});

test("section anchors render section content and header", async () => {
  const rendered = await render(
    <SectionAnchor id="custom" label="Custom" title="Custom Title">
      <div>Section content</div>
    </SectionAnchor>,
  );
  await expect.element(rendered.getByText("Custom Title")).toBeVisible();
  await expect.element(rendered.getByText("Section content")).toBeVisible();
});

test("advanced settings footer hides while search filters are active", async () => {
  const filtered = await render(
    <AdvancedSettingsFooterContent hasActiveFilters isAdvancedVisible={false} onToggleShowAdvanced={noop} />,
  );
  await expect.element(filtered.getByRole("button", { name: "显示高级设置" })).not.toBeInTheDocument();

  const browse = await render(
    <AdvancedSettingsFooterContent hasActiveFilters={false} isAdvancedVisible={false} onToggleShowAdvanced={noop} />,
  );
  await expect.element(browse.getByRole("button", { name: "显示高级设置" })).toBeVisible();
});

test("server path fields keep autocomplete suggestions without browse buttons", async () => {
  const services = createSettingsServices({
    getPathSuggestions: () => [
      { label: "Movies", path: "E:/Movies" },
      { label: "Output", path: "E:/Output" },
    ],
  });

  const screen = await render(
    <FormHarness services={services} values={{ paths: { mediaPath: "" } }}>
      <ServerPathField
        field={{
          name: "paths.mediaPath",
          onBlur: noop,
          onChange: noop,
          ref: noop,
          value: "",
        }}
      />
    </FormHarness>,
  );

  expect(screen.container.querySelector('input[aria-autocomplete="list"]')).not.toBeNull();
  expect(screen.container.querySelector("button")).toBeNull();
  expect(screen.container.querySelector("datalist")).toBeNull();
});

test("paths section surfaces scan exclusions", async () => {
  const screen = await render(
    <FormHarness
      values={{
        paths: {
          defaultScanExcludeDirs: ["E:/Output", "failed_22"],
        },
      }}
    >
      <PathsSection />
    </FormHarness>,
  );

  await expect.element(screen.getByText("排除目录")).toBeVisible();
  const pathInputs = Array.from(
    screen.container.querySelectorAll('input[aria-autocomplete="list"]'),
  ) as HTMLInputElement[];
  expect(pathInputs.some((input) => input.value === "E:/Output")).toBe(true);
  expect(pathInputs.some((input) => input.value === "failed_22")).toBe(true);
  expect(pathInputs.length).toBeGreaterThanOrEqual(2);
});

test("classification keyword lists add, remove and save multiple values independently", async () => {
  const saveConfig = vi.fn(async () => undefined);
  const screen = await render(
    <FormHarness values={defaultConfiguration} services={createSettingsServices({ saveConfig })}>
      <FilenameFilteringSection />
    </FormHarness>,
  );
  for (const [key, values] of [
    ["subtitleKeywords", ["HANZI", "字幕组"]],
    ["umrKeywords", ["LTX", "restored"]],
    ["uncensoredKeywords", ["RAW", "无修正"]],
    ["leakKeywords", ["LEAKED", "流出版"]],
  ] as const) {
    const field = screen.container.querySelector(`[data-field-name="scrape.${key}"]`);
    if (!field) throw new Error(`Missing keyword list: ${key}`);
    const row = page.elementLocator(field);
    await row.getByRole("textbox").fill(values.join(","));
    await row.getByRole("button", { name: "添加", exact: true }).click();
    for (const value of values) await expect.element(row.getByText(value, { exact: true })).toBeVisible();
    await expect
      .poll(() => saveConfig.mock.calls)
      .toContainEqual([{ scrape: { [key]: [...defaultConfiguration.scrape[key], ...values] } }]);
    await row.getByRole("button", { name: `移除 ${values[0]}`, exact: true }).click();
    await expect.element(row.getByText(values[0], { exact: true })).not.toBeInTheDocument();
    await expect
      .poll(() => saveConfig.mock.calls)
      .toContainEqual([{ scrape: { [key]: [...defaultConfiguration.scrape[key], values[1]] } }]);
  }
});

test.each(["deepl", "baidu"] as const)("translation verification sends edited %s credentials", async (engine) => {
  const testTranslation = vi.fn(async () => ({ status: "ok" as const, sample: "测试译文" }));
  const screen = await render(
    <FormHarness
      values={{ ...defaultConfiguration, translate: { ...defaultConfiguration.translate, engine } }}
      services={createSettingsServices({ testTranslation })}
    >
      <TranslateTopLevelSection />
    </FormHarness>,
  );
  const credentials =
    engine === "deepl" ? { deeplApiKey: "edited-key" } : { baiduAppId: "edited-app", baiduSecretKey: "edited-secret" };
  const labels: Record<string, string> = {
    deeplApiKey: "DeepL API 密钥",
    baiduAppId: "百度翻译 APPID",
    baiduSecretKey: "百度翻译密钥",
  };
  for (const [key, value] of Object.entries(credentials)) {
    await screen.getByLabelText(labels[key], { exact: true }).fill(value);
  }
  await expect.element(screen.getByRole("switch", { name: "启用内容翻译" })).toBeVisible();
  expect(screen.container.querySelector('[data-field-name="translate.llmModelName"]')).toBeNull();
  await screen.getByRole("button", { name: "验证元数据翻译" }).click();
  expect(testTranslation).toHaveBeenCalledWith(
    expect.objectContaining({ engine, targetLanguage: "zh-CN", ...credentials }),
  );
});

test("LLM settings save independently, recognition restores defaults and translation verification uses edits", async () => {
  const saveConfig = vi.fn(async () => undefined);
  const resetConfig = vi.fn(async (_path?: string) => undefined);
  const testTranslation = vi.fn(async () => ({ status: "ok" as const, sample: "测试译文" }));
  const screen = await render(
    <FormHarness
      values={{
        ...defaultConfiguration,
        scrape: { ...defaultConfiguration.scrape, aiNumberFallback: true },
        translate: {
          ...defaultConfiguration.translate,
          llmNumberRecognitionPrompt: "Saved extraction instructions",
          llmReasoning: "medium",
          llmOutputFormat: "json_schema",
        },
      }}
      defaultValues={defaultConfiguration}
      services={createSettingsServices({ saveConfig, resetConfig, testTranslation })}
    >
      <TranslateTopLevelSection />
    </FormHarness>,
  );
  const fallbackModel = screen.getByLabelText("LLM 备用翻译模型", { exact: true });
  await expect.element(fallbackModel).toHaveValue("");
  await fallbackModel.fill("backup-model");
  (fallbackModel.element() as HTMLInputElement).blur();
  await expect
    .poll(() => saveConfig.mock.calls)
    .toContainEqual([{ translate: { llmFallbackModelName: "backup-model" } }]);
  await fallbackModel.fill("");
  (fallbackModel.element() as HTMLInputElement).blur();
  await expect.poll(() => saveConfig.mock.calls).toContainEqual([{ translate: { llmFallbackModelName: "" } }]);
  const extraInstructions = "\nAdditional instruction".repeat(40);
  const recognitionPrompt = screen.getByLabelText("LLM 兜底番号识别提示词", { exact: true });
  await expect.element(recognitionPrompt).toHaveValue("Saved extraction instructions");
  const resetRecognition = screen.getByRole("button", { name: "将 LLM 兜底番号识别提示词 恢复为默认值" });
  await expect.element(resetRecognition).toBeVisible();
  await expect.element(resetRecognition).toHaveTextContent("恢复默认值");
  const prompts = [
    ["llmSystemPrompt", "LLM 前置提示词", `Shared context${extraInstructions}`],
    ["llmPrompt", "LLM 翻译提示词", `Translate to {lang}: {content}${extraInstructions}`],
    [
      "llmNumberRecognitionPrompt",
      "LLM 兜底番号识别提示词",
      `Extract only codes present in the source${extraInstructions}`,
    ],
  ] as const;
  for (const [key, label, value] of prompts) {
    const field = screen.getByLabelText(label, { exact: true });
    const textarea = field.element() as HTMLTextAreaElement;
    const initialHeight = textarea.clientHeight;
    await field.fill(value);
    expect(textarea.clientHeight).toBe(initialHeight);
    expect(textarea.scrollHeight).toBeGreaterThan(textarea.clientHeight);
    textarea.scrollTop = 0;
    textarea.scrollTop = textarea.scrollHeight;
    expect(textarea.scrollTop).toBeGreaterThan(0);
    textarea.blur();
    await expect.poll(() => saveConfig.mock.calls).toContainEqual([{ translate: { [key]: value } }]);
  }
  await screen.getByRole("button", { name: "验证元数据翻译" }).click();
  expect(testTranslation).toHaveBeenCalledWith(
    expect.objectContaining({ llmSystemPrompt: prompts[0][2], llmPrompt: prompts[1][2] }),
  );
  await resetRecognition.click();
  await expect.poll(() => resetConfig.mock.calls).toEqual([["translate.llmNumberRecognitionPrompt"]]);
  await expect.element(recognitionPrompt).toHaveValue(defaultConfiguration.translate.llmNumberRecognitionPrompt);
  for (const [, label, value] of prompts.slice(0, 2)) {
    await expect.element(screen.getByLabelText(label, { exact: true })).toHaveValue(value);
  }
  await recognitionPrompt.fill("New extraction instructions");
  await expect
    .poll(() => saveConfig.mock.calls)
    .toContainEqual([{ translate: { llmNumberRecognitionPrompt: "New extraction instructions" } }]);
  resetConfig.mockRejectedValueOnce(new Error("Reset unavailable"));
  await resetRecognition.click();
  await expect.element(screen.getByText("Reset unavailable", { exact: true })).toBeVisible();
  await expect.element(recognitionPrompt).toHaveValue("New extraction instructions");
  await screen.getByRole("combobox", { name: "服务类型", exact: true }).click();
  await page.getByRole("option", { name: "DeepSeek", exact: true }).click();
  await expect
    .element(screen.getByRole("combobox", { name: "LLM 推理强度", exact: true }))
    .toHaveTextContent("服务端默认");
  await expect
    .element(screen.getByRole("combobox", { name: "输出格式", exact: true }))
    .toHaveTextContent("JSON Object");
  await expect
    .poll(() => saveConfig.mock.calls)
    .toContainEqual([
      {
        translate: expect.objectContaining({
          llmServiceType: "deepseek",
          llmReasoning: "default",
          llmOutputFormat: "json_object",
        }),
      },
    ]);
});

test("settings sections expose public labels and the library template notice", async () => {
  const network = await render(
    <FormHarness
      values={{
        network: {
          proxyType: "none",
          proxy: "",
          useProxy: false,
          timeout: 30,
          retryCount: 3,
          javdbCookie: "",
          javbusCookie: "",
        },
      }}
    >
      <NetworkTopLevelSection />
    </FormHarness>,
  );
  await expect.element(network.getByText("网络连接")).toBeVisible();
  await expect.element(network.getByText("代理类型")).toBeVisible();
  expect(network.container.textContent).not.toContain("JavDB Cookie");

  const sites = await render(
    <FormHarness values={defaultConfiguration}>
      <SitesTopLevelSection />
    </FormHarness>,
  );
  await expect.element(sites.getByRole("heading", { name: "站点", exact: true })).toBeVisible();
  await expect.element(sites.getByRole("link", { name: "https://javdb.com", exact: true })).toBeVisible();
  await expect.element(sites.getByText("JavDB Cookie")).toBeVisible();
  const cookie = sites.container.querySelector('textarea[name="network.javdbCookie"]');
  if (!cookie) throw new Error("Missing JavDB cookie field");
  await page.elementLocator(cookie).fill("session=draft");
  await sites.getByRole("button", { name: "验证 Cookie" }).first().click();
  expect(baseSettingsServices.checkCookies).toHaveBeenCalledWith({
    javdbCookie: "session=draft",
    javbusCookie: "",
    fantiaCookie: "",
    javdbUrl: "",
    javbusUrl: "",
  });
  expect(sites.container.querySelector('a[href="https://s1s1s1.com"]')).toBeNull();

  const translate = await render(
    <FormHarness
      values={{
        scrape: { aiNumberFallback: true },
        translate: {
          ...defaultConfiguration.translate,
          enableTranslation: false,
          engine: "google",
          targetLanguage: "zh-CN",
        },
      }}
    >
      <TranslateTopLevelSection />
    </FormHarness>,
  );
  await expect.element(translate.getByText("翻译服务")).toBeVisible();
  await expect.element(translate.getByText("翻译引擎")).toBeVisible();
  await expect.element(translate.getByLabelText("LLM 主模型名称", { exact: true })).toBeVisible();
  await expect.element(translate.getByLabelText("LLM 备用翻译模型", { exact: true })).not.toBeInTheDocument();
  await expect.element(translate.getByLabelText("LLM 前置提示词", { exact: true })).toBeVisible();
  await expect.element(translate.getByLabelText("LLM 兜底番号识别提示词", { exact: true })).toBeVisible();
  await expect.element(translate.getByLabelText("LLM 翻译提示词", { exact: true })).toBeVisible();
  await expect.element(translate.getByRole("button", { name: "验证元数据翻译" })).toBeVisible();

  const paths = await render(
    <FormHarness values={{ paths: { defaultScanExcludeDirs: [] } }}>
      <PathsTopLevelSection />
    </FormHarness>,
  );
  await expect.element(paths.getByText("路径", { exact: true })).toBeVisible();

  const naming = await render(
    <FormHarness values={{ naming: { assetNamingMode: "fixed" } }}>
      <NamingSection />
    </FormHarness>,
  );
  // Folder and file templates are per library now, so the naming section points there instead.
  await expect.element(naming.getByText("文件夹与文件名模板按库设置", { exact: false })).toBeVisible();

  const advancedDownload = await render(
    <FormHarness values={{ download: { downloadPoster: true } }}>
      <SettingsSectionModeProvider mode="advanced">
        <AssetDownloadsSection />
      </SettingsSectionModeProvider>
    </FormHarness>,
  );
  await expect.element(advancedDownload.getByText("剧照下载并发")).not.toBeInTheDocument();
  await expect.element(advancedDownload.getByText("下载海报")).not.toBeInTheDocument();
});

test("NFO settings render the configured enum list only while NFO generation is enabled", async () => {
  const disabled = await render(
    <FormHarness values={{ download: { generateNfo: false, nfoIgnoreFields: ["director", "trailer"] } }}>
      <NfoSection />
    </FormHarness>,
  );
  await expect.element(disabled.getByText("NFO 忽略字段")).not.toBeInTheDocument();

  const enabled = await render(
    <FormHarness
      values={{
        download: {
          generateNfo: true,
          nfoIgnoreFields: ["num", "director", "trailer"],
          nfoNaming: "both",
        },
      }}
    >
      <NfoSection />
    </FormHarness>,
  );

  await expect.element(enabled.getByText("NFO 忽略字段")).toBeVisible();
  await expect.element(enabled.getByText("num（番号兼容字段）")).toBeVisible();
  await expect.element(enabled.getByText("director（导演）")).toBeVisible();
  await expect.element(enabled.getByText("trailer（预告片）")).toBeVisible();
  await expect
    .element(
      enabled.getByText("选择不写入 NFO 的可选字段；标题、番号、演员等核心字段始终保留。空白表示写入全部可选字段。"),
    )
    .toBeVisible();
});

test("poster badge settings follow the badge switch", async () => {
  for (const [downloadPoster, tagBadges] of [
    [false, true],
    [true, false],
    [true, true],
  ]) {
    const screen = await render(
      <FormHarness
        values={{
          download: { ...defaultConfiguration.download, downloadPoster, tagBadges, tagBadgeLook: "image" as const },
        }}
      >
        <AssetDownloadsSection />
      </FormHarness>,
    );
    await expect.element(screen.getByText("海报角标", { exact: true })).toBeVisible();
    for (const label of ["角标外观", "添加角标", "图片目录"]) {
      if (tagBadges) await expect.element(screen.getByText(label, { exact: true })).toBeVisible();
      else await expect.element(screen.getByText(label, { exact: true })).not.toBeInTheDocument();
    }
    await screen.unmount();
  }
});

test("watermark settings preview responds to edits and exposes loading, error and disabled states", async () => {
  const previewPosterBadges = vi.fn(
    async (_input: AppPreviewPosterBadgesInput) =>
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2l8AAAAASUVORK5CYII=",
  );
  const services = createSettingsServices({ previewPosterBadges });
  const screen = await render(
    <FormHarness services={services} values={{ download: { ...defaultConfiguration.download, tagBadges: true } }}>
      <WatermarkSettings />
    </FormHarness>,
  );
  await expect.element(screen.getByRole("img", { name: "角标预览" })).toBeVisible();
  expect(previewPosterBadges.mock.lastCall?.[0]).toMatchObject({
    tagBadgeLook: "arrow",
    tagBadgeItems: defaultConfiguration.download.tagBadgeItems,
  });
  await screen.getByRole("button", { name: "添加角标" }).click();
  await screen.getByText("低画质", { exact: true }).click();
  await expect.poll(() => previewPosterBadges.mock.lastCall?.[0].tagBadgeItems?.at(-1)?.condition).toBe("lowQuality");
  const scaleField = screen.container.querySelector('[data-field-name="download.tagBadgeSizePercent"]');
  if (!scaleField) throw new Error("Scale field missing");
  const scale = page.elementLocator(scaleField).getByRole("spinbutton");
  previewPosterBadges.mockRejectedValueOnce(new Error("broken custom image"));
  await scale.fill("125");
  await expect.element(screen.getByText(/broken custom image/u)).toBeVisible();
  const toggle = screen.container.querySelector('[data-field-name="download.tagBadges"]');
  if (!toggle) throw new Error("Watermark switch missing");
  await page.elementLocator(toggle).getByRole("switch").click();
  await expect.element(screen.getByRole("img", { name: "角标预览" })).not.toBeInTheDocument();
});
