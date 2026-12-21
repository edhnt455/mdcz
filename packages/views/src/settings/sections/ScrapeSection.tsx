import {
  BoolField,
  ChipArrayFieldWrapper,
  EnumField,
  NumberField,
  PathArrayFieldWrapper,
  PathFieldWrapper,
  TextField,
} from "../../config-form/FieldRenderer";
import { SettingValues } from "../SettingTopic";

const PROXY_TYPE_OPTIONS = ["none", "http", "https", "socks5"];
export function PathsSection() {
  return (
    <>
      <PathArrayFieldWrapper name="paths.defaultScanExcludeDirs" />
      <PathFieldWrapper name="paths.actorPhotoFolder" isDirectory />
      <TextField name="paths.sceneImagesFolder" />
      <PathFieldWrapper name="paths.configDirectory" isDirectory />
    </>
  );
}

export function ScrapePacingSection() {
  return (
    <>
      <BoolField name="scrape.autoResolveDuplicates" />
      <NumberField name="scrape.threadNumber" min={1} max={128} />
    </>
  );
}
export function FilenameFilteringSection() {
  return (
    <>
      <BoolField name="scrape.aiNumberFallback" />
      <ChipArrayFieldWrapper name="scrape.filenameIgnoreTokens" />
      <ChipArrayFieldWrapper name="scrape.filenameBlacklistTokens" />
      <NumberField name="scrape.minVideoSizeMb" min={0} max={10240} />
      <ChipArrayFieldWrapper name="scrape.subtitleKeywords" />
      <ChipArrayFieldWrapper name="scrape.umrKeywords" />
      <ChipArrayFieldWrapper name="scrape.uncensoredKeywords" />
      <ChipArrayFieldWrapper name="scrape.leakKeywords" />
    </>
  );
}

export function NetworkConnectionSection() {
  return (
    <>
      <SettingValues>
        <EnumField name="network.proxyType" options={PROXY_TYPE_OPTIONS} />
        <TextField name="network.proxy" />
      </SettingValues>
      <BoolField name="network.useProxy" />
      <SettingValues>
        <NumberField name="network.timeout" min={1} max={300} />
        <NumberField name="network.retryCount" min={0} max={10} />
      </SettingValues>
    </>
  );
}
