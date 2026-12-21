import { basename, extname } from "node:path";
import {
  DEFAULT_FILENAME_KEYWORDS,
  type FilenameKeywords,
  filenameKeywordPattern,
  stripFilenameKeywords,
} from "@mdcz/shared/filenameKeywords";
import type { FileInfo, SubtitleTag } from "@mdcz/shared/types";

// `\d{3,4}P` also reads back the `<height>p` version labels, whose heights come from probing (e.g. 800p).
const RESOLUTION_PATTERNS = [/\b8K\b/iu, /\b4K\b/iu, /\b\d{3,4}P\b/iu];
const PART_PATTERN = /([-_.\s](?:CD|PART|DISC|EP)[-_\s]?(\d{1,2}))(?=$|[-_.\s])/giu;
const FC2_JP_PART_PATTERN = /([-_.\s](前番|前編|後番|後編))(?=$|[-_.\s])/gu;
const FC2_CIRCLED_PART_DIGITS = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨"] as const;
const FC2_RAW_NUMBER_WITH_CIRCLED_SUFFIX_PATTERN =
  /(FC2(?:[-_.\s]?PPV)?[-_.\s]?\d{5,})([-_.\s](?:.+?[-_.\s])?([①②③④⑤⑥⑦⑧⑨]))$/iu;
const TRAILING_PART_PATTERN = /[-_.\s](?:CD|DISC|PART|EP)[-_\s]?\d{1,2}$/iu;
const TRAILING_FC2_JP_PART_PATTERN = /[-_.\s](?:前番|前編|後番|後編)$/u;
const TRAILING_BARE_PART_PATTERN = /[-_.\s][1-9]$/u;
const TRAILING_ALPHA_PART_PATTERN = /[-_.\s][A-Z]$/iu;
const TRAILING_FC2_CIRCLED_PART_SUFFIX_PATTERN = /[-_.\s](?:(?!FC2[-_.\s]?\d).+?[-_.\s])?[①②③④⑤⑥⑦⑧⑨]$/iu;

const SHORT_TOKEN_PATTERNS = [
  "4K",
  "4KS",
  "8K",
  "FHD",
  "HD",
  "SD",
  "HEVC",
  "H264",
  "H265",
  "X264",
  "X265",
  "AAC",
  "DVD",
  "FULL",
] as const;

const COMMON_DOMAIN_PATTERN =
  /(?:^|[-_.\s[@])(?:WWW\.)?[A-Z0-9_-]+\.(?:COM|NET|ORG|LA|CC|ME|XYZ|TOP|VIP|TV)(?=$|[-_.\s@\]])\]?@?/giu;
// A tag can also be a catalog prefix, as in SD-123.
const SHORT_TOKEN_PATTERN = new RegExp(
  String.raw`(?:^|[-_.\s\[@])(?:(?:2160|1080|720)P|(?:${SHORT_TOKEN_PATTERNS.join("|")})(?![-_.\s]+\d{2}))(?:\]|(?=$|[-_.\s@\[]))`,
  "giu",
);

const stripTrailingTokens = (value: string, options: { stripBarePart: boolean }): string => {
  let current = value;

  while (true) {
    const next = current.replace(TRAILING_PART_PATTERN, "").replace(TRAILING_FC2_JP_PART_PATTERN, "");
    const stripped = options.stripBarePart ? next.replace(TRAILING_BARE_PART_PATTERN, "") : next;

    if (stripped === current) {
      return stripped;
    }

    current = stripped;
  }
};

const STUDIO_PREFIX_ALIASES: readonly (readonly [RegExp, string])[] = [
  [/FC2[-_ ]?PPV[-_\s]?(?=\d)/giu, "FC2-"],
  [/GACHIPPV/giu, "GACHI"],
  [/KIN8(?:TENGOKU)?[-_\s]?(?=\d)/giu, "KIN8-"],
  [/(?<![A-Z\d])(?:(?:DL[-_.\s]?)?GETCHU[-_.\s]*(?:ITEM[-_.\s]*)?|ITEM(?=\d{6,8}(?!\d)))(?=\d)/giu, "GETCHU-"],
];

const normalizeStudioPrefix = (value: string): string =>
  STUDIO_PREFIX_ALIASES.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), value);

const normalizeName = (rawName: string, escapeStrings: string[] = [], options: { stripBarePart: boolean }): string => {
  let normalized = rawName.normalize("NFC").toUpperCase();

  for (const token of escapeStrings) {
    if (!token.trim()) {
      continue;
    }
    normalized = normalized.replaceAll(token.toUpperCase(), "");
  }

  normalized = normalizeStudioPrefix(normalized.replace(SHORT_TOKEN_PATTERN, "-"))
    .replace(/--+/gu, "-")
    .replace(/\d{4}[-_.]\d{1,2}[-_.]\d{1,2}/gu, "")
    .replace(/[-[]\d{2}[-_.]\d{2}[-_.]\d{2}\]?/gu, "")
    .replace(/[-_.\s][A-Z0-9]\.$/gu, "");

  normalized = stripTrailingTokens(normalized, options)
    .replace(/[-_.\s]+/gu, "-")
    .replace(/^[-_.\s]+|[-_.\s]+$/gu, "");

  return normalized;
};

const normalizeRawName = (rawName: string, escapeStrings: string[] = []): string =>
  normalizeName(rawName, escapeStrings, { stripBarePart: true });

const normalizePartProbeName = (rawName: string, escapeStrings: string[] = []): string =>
  normalizeName(rawName.replace(COMMON_DOMAIN_PATTERN, "-"), escapeStrings, { stripBarePart: false });

const findSuffixAfterNumber = (stem: string, number: string, escapeStrings: string[] = []): string | undefined => {
  const normalizedProbe = normalizePartProbeName(stem, escapeStrings);
  const normalizedNumber = number
    .trim()
    .toUpperCase()
    .replace(/[_\s]+/gu, "-");
  if (!normalizedNumber) {
    return undefined;
  }

  const numberIndex = normalizedProbe.indexOf(normalizedNumber);
  if (numberIndex < 0) {
    return undefined;
  }

  return normalizedProbe.slice(numberIndex + normalizedNumber.length);
};

const normalizeNumber = (value: string): string => {
  return value
    .replace(/^FC-/u, "FC2-")
    .replace(/--+/gu, "-")
    .replace(/^[-_.\s]+|[-_.\s]+$/gu, "");
};

type NumberExtractionRule = {
  pattern: RegExp;
  format?: (match: RegExpMatchArray) => string;
};

const joinFirstTwoCaptures = (match: RegExpMatchArray): string => `${match[1]}-${match[2]}`;
const formatFirstCapture = (prefix: string): NonNullable<NumberExtractionRule["format"]> => {
  return (match) => `${prefix}-${match[1]}`;
};

// Caribbeancompr is a separate studio that shares Caribbeancom's prefix. Surnames end or start with "mura"
// (`Nakamura`, `Murakami`), so that tag alone must not touch other letters.
const DATE_SEQUENCE_STUDIO =
  "(?<studio>1PON(?:DO)?|10MU(?:SUME)?|CARIB(?:BEANCOM)?(?:PR)?|PACO(?:PACOMAMA)?|MURAMURA|(?<![A-Z])MURA(?![A-Z]))";
const DATE_SEQUENCE = String.raw`(?<date>\d{6})[-_](?<sequence>\d{2,4})`;
// Canonical prefix, separator and sequence length of each date-sequence studio.
const DATE_SEQUENCE_FORMATS: Record<string, { separator: string; sequence: RegExp }> = {
  "1PON": { separator: "_", sequence: /^\d{3}$/u },
  "10MU": { separator: "_", sequence: /^\d{2}$/u },
  CARIB: { separator: "-", sequence: /^\d{3}$/u },
  CARIBPR: { separator: "_", sequence: /^\d{3}$/u },
  PACO: { separator: "_", sequence: /^\d{3}$/u },
  MURA: { separator: "_", sequence: /^\d{3,4}$/u },
};
// Studio tags lead (`1pon-100524_001`) or trail (`100524_001-1pon`) the number.
const TAGGED_DATE_SEQUENCE_PATTERNS = [
  new RegExp(String.raw`${DATE_SEQUENCE_STUDIO}[-_.\s]*${DATE_SEQUENCE}(?!\d)`, "giu"),
  new RegExp(String.raw`(?<!\d)${DATE_SEQUENCE}[-_.\s]*${DATE_SEQUENCE_STUDIO}`, "giu"),
];

/** The studio and its own label of a date-sequence number that names its studio, e.g. `1PON` and `100524_001`. */
export const readTaggedDateSequence = (text: string): { studio: string; label: string } | undefined => {
  for (const pattern of TAGGED_DATE_SEQUENCE_PATTERNS) {
    for (const { groups } of text.matchAll(pattern)) {
      if (!groups) continue;
      const tag = groups.studio.toUpperCase();
      const studio = tag.startsWith("CARIB") ? (tag.endsWith("PR") ? "CARIBPR" : "CARIB") : tag.slice(0, 4);
      const format = DATE_SEQUENCE_FORMATS[studio];
      if (!format?.sequence.test(groups.sequence)) continue;
      return { studio, label: `${groups.date}${format.separator}${groups.sequence}` };
    }
  }
  return undefined;
};

/** A number the user typed, with its studio spelled the way file names are read (`PACOPACOMAMA-…` → `PACO-…`). */
export const normalizeTypedNumber = (number: string): string => {
  const typed = number.trim().toUpperCase();
  const tagged = readTaggedDateSequence(typed);
  return tagged ? `${tagged.studio}-${tagged.label}` : normalizeNumber(normalizeStudioPrefix(typed));
};

const ORDERED_NUMBER_EXTRACTION_RULES: NumberExtractionRule[] = [
  { pattern: /(FC2-\d{5,})/iu },
  { pattern: /(FC2\d{5,})/iu },
  { pattern: /(?<![A-Z\d])(GETCHU-\d{4,})(?!\d)/iu },
  { pattern: /(HEYZO-\d{3,})/iu },
  { pattern: /(HEYZO\d{3,})/iu },
  { pattern: /(TH101-\d{3,}-\d{5,})/iu },
  { pattern: /H0930-?([A-Z]{2,}\d{2,}[A-Z]?)/iu, format: formatFirstCapture("H0930") },
  { pattern: /H4610-?([A-Z]{2,}\d{2,}[A-Z]?)/iu, format: formatFirstCapture("H4610") },
  { pattern: /(T28-?\d{3,})/iu },
  { pattern: /(S2M[BD]*-\d{3,})/iu },
  { pattern: /(MCB3D[BD]*-\d{2,})/iu },
  { pattern: /(KIN8(?:TENGOKU)?-?\d{3,})/iu },
  { pattern: /(CW3D2D?BD-?\d{2,})/iu },
  { pattern: /(MMR-?[A-Z]{2,}-?\d+[A-Z]*)/iu },
  { pattern: /(XXX-AV-\d{4,})/iu },
  { pattern: /(MKY-[A-Z]+-\d{3,})/iu },
  { pattern: /([A-Z]{2,})00(\d{3})/iu, format: joinFirstTwoCaptures },
  { pattern: /(\d{2,}[A-Z]{2,}-\d{2,}[A-Z]?)/iu },
  { pattern: /((?=[A-Z0-9]*[A-Z])[A-Z0-9]{2,}-\d{2,}[A-Z]?)/iu },
  { pattern: /(?:^|[^A-Z0-9])(N\d{4})(?![A-Z0-9])/iu },
  { pattern: /([A-Z]+-[A-Z]\d+)/iu },
  { pattern: /(?<!\d)(\d{6}-\d{2,3})(?!\d)/u },
  { pattern: /(\d{2,}[-_]\d{2,})/iu },
  { pattern: /(\d{3,}-[A-Z]{3,})/iu },
  { pattern: /H_\d{3,}([A-Z]{2,})(\d{2,})/iu, format: joinFirstTwoCaptures },
  { pattern: /([A-Z]{3,}).*?(\d{2,})/iu, format: joinFirstTwoCaptures },
  { pattern: /([A-Z]{2,}).*?(\d{3,})/iu, format: joinFirstTwoCaptures },
];

export const extractNumber = (
  fileName: string,
  escapeStrings: string[] = [],
  keywords: FilenameKeywords = DEFAULT_FILENAME_KEYWORDS,
): string => {
  const cleanedName = stripFilenameKeywords(fileName.replace(COMMON_DOMAIN_PATTERN, "-"), keywords);
  const taggedDateSequence = readTaggedDateSequence(cleanedName);
  if (taggedDateSequence) {
    return `${taggedDateSequence.studio}-${taggedDateSequence.label}`;
  }

  const normalized = normalizeRawName(cleanedName, escapeStrings);
  const rule = ORDERED_NUMBER_EXTRACTION_RULES.find(({ pattern }) => pattern.test(normalized));
  const match = rule ? normalized.match(rule.pattern) : null;
  // A name no rule matches has no number; returning the whole name would become a pseudo-number that queries every
  // site instead of parking the file as `no_number`.
  if (!rule || !match) return "";
  const number = normalizeNumber(rule.format?.(match) ?? match[1] ?? match[0]);

  // Name normalization turns every separator into "-", but in a bare date-sequence number "_" and "-" name
  // different studios, so read the separator before normalization collapses it.
  const dateSequence = number.match(/^(\d{6})-(\d{2,3})$/u);
  return dateSequence
    ? (cleanedName.match(new RegExp(String.raw`(?<!\d)${dateSequence[1]}[-_]${dateSequence[2]}(?!\d)`, "u"))?.[0] ??
        number)
    : number;
};

const detectNamedPart = (stem: string, number: string): FileInfo["part"] | undefined => {
  const keywordMatches = Array.from(stem.matchAll(PART_PATTERN));
  const keywordMatch = keywordMatches.at(-1);
  if (keywordMatch) {
    return {
      number: Number.parseInt(keywordMatch[2], 10),
      suffix: keywordMatch[1],
    };
  }

  if (!number.toUpperCase().startsWith("FC2-")) {
    return undefined;
  }

  const jpMatches = Array.from(stem.matchAll(FC2_JP_PART_PATTERN));
  const jpMatch = jpMatches.at(-1);
  if (!jpMatch) {
    return undefined;
  }

  const token = jpMatch[2];
  return {
    number: token === "前番" || token === "前編" ? 1 : 2,
    suffix: jpMatch[1],
  };
};

const detectCircledPart = (
  stem: string,
  number: string,
  escapeStrings: string[] = [],
): FileInfo["part"] | undefined => {
  if (!number.toUpperCase().startsWith("FC2-")) {
    return undefined;
  }

  const remainder = findSuffixAfterNumber(stem, number, escapeStrings);
  if (!remainder) {
    return undefined;
  }

  if (!TRAILING_FC2_CIRCLED_PART_SUFFIX_PATTERN.test(remainder)) {
    return undefined;
  }

  const rawMatch = stem.match(FC2_RAW_NUMBER_WITH_CIRCLED_SUFFIX_PATTERN);
  if (!rawMatch) {
    return undefined;
  }

  const digit = rawMatch[3] as (typeof FC2_CIRCLED_PART_DIGITS)[number];
  const partNumber = FC2_CIRCLED_PART_DIGITS.indexOf(digit) + 1;
  if (partNumber <= 0) {
    return undefined;
  }

  return {
    number: partNumber,
    suffix: rawMatch[2],
  };
};

const TRAILING_RAW_BARE_PART_PATTERN = /([-_.\s][1-9])$/u;
const TRAILING_RAW_ALPHA_PART_PATTERN = /([-_.\s][A-Z])$/iu;

const detectBareNumericPart = (
  stem: string,
  number: string,
  escapeStrings: string[] = [],
): FileInfo["part"] | undefined => {
  const remainder = findSuffixAfterNumber(stem, number, escapeStrings);
  if (!remainder) {
    return undefined;
  }

  const remainderMatch = remainder.match(/^-([1-9])$/u);
  if (!remainderMatch) {
    return undefined;
  }

  const rawSuffixMatch = stem.match(TRAILING_RAW_BARE_PART_PATTERN);
  if (!rawSuffixMatch) {
    return undefined;
  }

  return {
    number: Number.parseInt(remainderMatch[1], 10),
    suffix: rawSuffixMatch[1],
  };
};

const detectAlphabeticPart = (
  stem: string,
  number: string,
  escapeStrings: string[] = [],
): FileInfo["part"] | undefined => {
  const remainder = findSuffixAfterNumber(stem, number, escapeStrings);
  if (!remainder) {
    return undefined;
  }

  if (!TRAILING_ALPHA_PART_PATTERN.test(remainder)) {
    return undefined;
  }

  const remainderMatch = remainder.match(/^-([A-Z])$/u);
  if (!remainderMatch) {
    return undefined;
  }

  const rawSuffixMatch = stem.match(TRAILING_RAW_ALPHA_PART_PATTERN);
  if (!rawSuffixMatch) {
    return undefined;
  }

  return {
    number: remainderMatch[1].charCodeAt(0) - "A".charCodeAt(0) + 1,
    suffix: rawSuffixMatch[1],
  };
};

/** `numberMappings` (file name keyword -> number) wins over parsing, for names no rule can read. */
export const parseFileInfo = (
  filePath: string,
  escapeStrings: readonly string[] = [],
  numberMappings: Readonly<Record<string, string>> = {},
  keywords: FilenameKeywords = DEFAULT_FILENAME_KEYWORDS,
  numberOverride?: string,
): FileInfo => {
  const extension = extname(filePath);
  const stem = basename(filePath, extension);
  const normalizedStem = stem.normalize("NFC");
  const normalizedUpper = normalizedStem.toUpperCase();
  const mapped = Object.entries(numberMappings).find(([match]) =>
    normalizedUpper.includes(match.normalize("NFC").toUpperCase()),
  )?.[1];

  const normalizedPath = filePath.normalize("NFC");
  const umrPattern = filenameKeywordPattern(keywords.umrKeywords);
  const umrMatch = normalizedPath.search(umrPattern) >= 0;
  const subtitleTag: SubtitleTag | undefined =
    normalizedPath.replace(umrPattern, "").search(filenameKeywordPattern(keywords.subtitleKeywords)) >= 0
      ? "中文字幕"
      : undefined;
  const uncensoredMatch = normalizedPath.search(filenameKeywordPattern(keywords.uncensoredKeywords)) >= 0;
  const leakMatch = normalizedPath.search(filenameKeywordPattern(keywords.leakKeywords)) >= 0;
  const resolutionMatch = RESOLUTION_PATTERNS.map((pattern) => normalizedUpper.match(pattern)).find(Boolean);
  const tokens = [...escapeStrings];
  const explicitNumber = numberOverride ?? mapped;
  const number =
    explicitNumber === undefined
      ? extractNumber(normalizedStem, tokens, keywords)
      : normalizeTypedNumber(explicitNumber);
  const cleanedStem = stripFilenameKeywords(normalizedStem, keywords);
  const part =
    detectNamedPart(cleanedStem, number) ??
    detectBareNumericPart(cleanedStem, number, tokens) ??
    detectAlphabeticPart(cleanedStem, number, tokens) ??
    detectCircledPart(cleanedStem, number, tokens);

  return {
    filePath,
    fileName: normalizedStem,
    extension,
    number,
    isSubtitled: Boolean(subtitleTag),
    subtitleTag,
    isUncensored: uncensoredMatch || umrMatch || leakMatch,
    filenameUncensoredChoice: umrMatch ? "umr" : leakMatch ? "leak" : uncensoredMatch ? "uncensored" : undefined,
    resolution: resolutionMatch?.[0],
    part,
  };
};

export const withPartFromRun = (
  fileInfo: FileInfo,
  movieFileNames: readonly string[],
  rules: FilenameKeywords = DEFAULT_FILENAME_KEYWORDS,
): FileInfo => {
  if (fileInfo.part && /^[-_.\s](?:[1-9]|[a-z])$/iu.test(fileInfo.part.suffix))
    fileInfo = { ...fileInfo, part: undefined };
  const position = movieFileNames.indexOf(fileInfo.fileName);
  if (fileInfo.part || position < 0 || movieFileNames.length < 2) return fileInfo;

  const names = movieFileNames.map((name) => name.toUpperCase().split(/[-_.\s]+/u));
  const [first] = names;
  const index = first.findIndex((word, at) => names.some((words) => words[at] !== word));
  const sharedWords = (words: string[]) => words.toSpliced(index, 1).join(" ");
  if (index < 1 || names.some((words) => sharedWords(words) !== sharedWords(first))) return fileInfo;

  const suffixes = names.map((words) => words[index]);
  const numbers = suffixes.every((suffix) => /^\d{1,2}$/u.test(suffix))
    ? suffixes.map(Number)
    : suffixes.map((suffix) => (/^[A-Z]$/u.test(suffix) ? suffix.charCodeAt(0) - "A".charCodeAt(0) + 1 : 0));
  if (numbers.toSorted((left, right) => left - right).some((number, at) => number !== at + 1)) return fileInfo;

  // `-C` marks Chinese subtitles in any other name, but is only the third part here.
  const words = fileInfo.fileName.split(/([-_.\s]+)/u);
  const suffix = words.splice(index * 2 - 1, 2).join("");
  const { isSubtitled, subtitleTag } = parseFileInfo(`${words.join("")}${fileInfo.extension}`, [], {}, rules);
  return { ...fileInfo, isSubtitled, subtitleTag, part: { number: numbers[position], suffix } };
};

const relativeRetryDirectory = (item: { rootId: string; relativePath: string }): string => {
  const slash = item.relativePath.lastIndexOf("/");
  const directory = slash === -1 ? "" : item.relativePath.slice(0, slash);
  return JSON.stringify([item.rootId, directory]);
};

export const scrapeRetryMovieKey = (
  item: { relativePath: string; manualUrl?: string | null },
  directoryIdentity: string,
  ignoreTokens: readonly string[] = [],
  keywords: FilenameKeywords = DEFAULT_FILENAME_KEYWORDS,
): string => {
  const parsed = parseFileInfo(item.relativePath, ignoreTokens, {}, keywords);
  const movieIdentity = parsed.number.trim().toUpperCase() || item.relativePath;
  return JSON.stringify([directoryIdentity, movieIdentity, item.manualUrl ?? ""]);
};

export const expandScrapeRetryItems = <
  T extends { id: string; rootId: string; relativePath: string; manualUrl?: string | null },
>(
  items: readonly T[],
  itemIds: readonly string[],
  ignoreTokens: readonly string[] = [],
  directoryOf: (item: T) => string = relativeRetryDirectory,
  keywords: FilenameKeywords = DEFAULT_FILENAME_KEYWORDS,
): string[] => {
  const keyOf = (item: T) => scrapeRetryMovieKey(item, directoryOf(item), ignoreTokens, keywords);
  const keys = new Set(items.filter((item) => itemIds.includes(item.id)).map(keyOf));
  return items.filter((item) => keys.has(keyOf(item))).map((item) => item.id);
};
