import { useT } from "../i18n";
import { SectionAnchor } from "./SectionAnchor";
import { useSettingsSearch } from "./SettingsSearchContext";
import { SettingsSectionModeProvider } from "./SettingsSectionModeContext";
import { useSettingsServices } from "./SettingsServices";
import { SettingTopic, SettingValues } from "./SettingTopic";
import { SiteListSection } from "./SiteListSection";
import {
  AggregationBehaviorSection,
  AggregationPrioritySection,
  AggregationScrapeSection,
  NamingDetails,
  PacingDetails,
} from "./sections/AdvancedSection";
import { NotificationsSection, PathMappingsField, QbittorrentSection } from "./sections/AutomationSection";
import { AssetDownloadsSection, NfoSection } from "./sections/DownloadSection";
import { IntegrationAccessPanel, QbittorrentStatusLine, useIntegrationStatus } from "./sections/IntegrationAccessPanel";
import { MediaServerSection } from "./sections/MediaServerSections";
import { NamingSection } from "./sections/NamingSection";
import {
  FilenameFilteringSection,
  NetworkConnectionSection,
  PathsSection,
  ScrapePacingSection,
} from "./sections/ScrapeSection";
import { TranslateSection } from "./sections/TranslateSection";

interface SiteOptionsProps {
  siteOptions: string[];
}

export function PathsTopLevelSection() {
  const t = useT();
  return (
    <SectionAnchor
      id="paths"
      label={t.settingsFields.sections.paths.label}
      title={t.settingsFields.sections.paths.label}
    >
      <SettingTopic title={t.settings.subsections.storage}>
        <PathsSection />
      </SettingTopic>
    </SectionAnchor>
  );
}

export function ScrapeTopLevelSection() {
  const t = useT();
  return (
    <SectionAnchor
      id="scrape"
      label={t.settingsFields.sections.scrape.label}
      title={t.settingsFields.sections.scrape.label}
    >
      <SettingTopic title={t.settings.subsections.scrapePacing}>
        <ScrapePacingSection />
      </SettingTopic>
      <SettingTopic title={t.settings.subsections.filenameFiltering}>
        <FilenameFilteringSection />
      </SettingTopic>
    </SectionAnchor>
  );
}

export function SitesTopLevelSection() {
  const t = useT();
  return (
    <SectionAnchor
      id="sites"
      label={t.settingsFields.sections.sites.label}
      title={t.settingsFields.sections.sites.label}
    >
      <SiteListSection />
    </SectionAnchor>
  );
}

export function NetworkTopLevelSection() {
  const t = useT();
  return (
    <SectionAnchor
      id="network"
      label={t.settingsFields.sections.network.label}
      title={t.settingsFields.sections.network.label}
    >
      <SettingTopic title={t.settings.subsections.proxyAndRequests}>
        <NetworkConnectionSection />
      </SettingTopic>
    </SectionAnchor>
  );
}

export function TranslateTopLevelSection() {
  const t = useT();
  return (
    <SectionAnchor
      id="translate"
      label={t.settingsFields.sections.translate.label}
      title={t.settingsFields.sections.translate.label}
    >
      <TranslateSection />
    </SectionAnchor>
  );
}

export function NamingTopLevelSection() {
  const t = useT();
  return (
    <SectionAnchor
      id="naming"
      label={t.settingsFields.sections.naming.label}
      title={t.settingsFields.sections.naming.label}
    >
      <NamingSection />
    </SectionAnchor>
  );
}

export function DownloadTopLevelSection() {
  const t = useT();
  return (
    <SectionAnchor
      id="download"
      label={t.settingsFields.sections.download.label}
      title={t.settingsFields.sections.download.label}
    >
      <SettingTopic title={t.settings.subsections.assetDownloads}>
        <AssetDownloadsSection />
      </SettingTopic>
      <SettingTopic title="NFO">
        <NfoSection />
      </SettingTopic>
    </SectionAnchor>
  );
}

export function MediaServerTopLevelSection() {
  const t = useT();
  return (
    <SectionAnchor
      id="mediaServer"
      label={t.settingsFields.sections.mediaServer.label}
      title={t.settingsFields.sections.mediaServer.label}
    >
      <MediaServerSection />
    </SectionAnchor>
  );
}

/** Downloader access, qBittorrent polling and notifications; only the server receives callbacks and sends messages. */
export function AutomationTopLevelSection() {
  const t = useT();
  const services = useSettingsServices();
  const search = useSettingsSearch();
  const status = useIntegrationStatus(services.integrations);

  return (
    <SectionAnchor
      id="automation"
      label={t.settingsFields.sections.automation.label}
      title={t.settingsFields.sections.automation.label}
    >
      <SettingTopic title={t.settings.integrations.access} description={t.settings.integrations.accessDescription}>
        {/* The key panel holds no settings fields, so a search only ever matches the fields around it. */}
        {services.integrations && !search.hasActiveFilters ? (
          <IntegrationAccessPanel
            integrations={services.integrations}
            cloudDriveLastEventAt={status?.cloudDrive.lastEventAt ?? null}
          />
        ) : null}
        <PathMappingsField />
      </SettingTopic>
      <SettingTopic
        title={t.settings.integrations.qbittorrent}
        description={t.settings.integrations.qbittorrentDescription}
      >
        <QbittorrentSection
          status={status && !search.hasActiveFilters ? <QbittorrentStatusLine status={status.qbittorrent} /> : null}
        />
      </SettingTopic>
      <SettingTopic title={t.settings.integrations.notifications}>
        <NotificationsSection />
      </SettingTopic>
    </SectionAnchor>
  );
}

export function AdvancedTopLevelSection({ siteOptions }: SiteOptionsProps) {
  const t = useT();
  const search = useSettingsSearch();

  if (!search.hasVisibleAdvancedEntries) {
    return null;
  }

  return (
    <SectionAnchor
      id="advancedSettings"
      label={t.settings.subsections.advanced}
      title={t.settings.subsections.advanced}
    >
      <SettingsSectionModeProvider mode="advanced">
        <SettingTopic title={t.settings.subsections.sources}>
          <AggregationPrioritySection siteOptions={siteOptions} />
        </SettingTopic>
        <SettingTopic title={t.settings.subsections.limits}>
          <SettingValues>
            <AggregationScrapeSection />
            <AggregationBehaviorSection />
          </SettingValues>
        </SettingTopic>
        <SettingTopic title={t.settings.subsections.scrapePacing}>
          <PacingDetails />
        </SettingTopic>
        <SettingTopic title={t.settings.subsections.filenames}>
          <NamingDetails />
        </SettingTopic>
      </SettingsSectionModeProvider>
    </SectionAnchor>
  );
}
