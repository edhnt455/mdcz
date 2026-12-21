import {
  expandScrapeRetryItems,
  extractNumber,
  parseFileInfo,
  withPartFromRun,
} from "@mdcz/runtime/scrape/utils/number";
import type { FilenameKeywords } from "@mdcz/shared/filenameKeywords";
import { describe, expect, it } from "vitest";

describe("extractNumber", () => {
  it("preserves explicit hyphenated catalog codes before bare part stripping", () => {
    const cases = [
      { input: "getchu-4040000", expected: "GETCHU-4040000" },
      { input: "getchu_123456", expected: "GETCHU-123456" },
      { input: "getchu4040000", expected: "GETCHU-4040000" },
      { input: "dlgetchu-4040000", expected: "GETCHU-4040000" },
      { input: "dl_getchu-4040000", expected: "GETCHU-4040000" },
      { input: "item4041234", expected: "GETCHU-4041234" },
      { input: "[DL.Getchu][Circle] Title (item4041234)", expected: "GETCHU-4041234" },
      { input: "[PNME-330][Getchu-4070490] title", expected: "GETCHU-4070490" },
      { input: "[SHC-094][Getchu-item4056783] title", expected: "GETCHU-4056783" },
      { input: "[getchu][Circle] SNSDE-044", expected: "SNSDE-044" },
      { input: "ITEM-123", expected: "ITEM-123" },
      { input: "[A2024_001A] getchu-4061009-C", expected: "GETCHU-4061009" },
      { input: "XGETCHU-4040000", expected: "XGETCHU-4040000" },
      { input: "新作.1080P.24.05.01.100524_001", expected: "100524_001" },
      { input: "MFC-2001", expected: "MFC-2001" },
      { input: "AFC-2001", expected: "AFC-2001" },
      { input: "CHS-123", expected: "CHS-123" },
      { input: "S2MBD-047", expected: "S2MBD-047" },
      { input: "H0930-gol205", expected: "H0930-GOL205" },
      { input: "h0930_gol205", expected: "H0930-GOL205" },
      { input: "h0930 gol205", expected: "H0930-GOL205" },
      { input: "H4610-ori696", expected: "H4610-ORI696" },
      { input: "h4610_ori641", expected: "H4610-ORI641" },
      { input: "h4610 ori641", expected: "H4610-ORI641" },
      { input: "1pondo-100524_001", expected: "1PON-100524_001" },
      { input: "1PON-100524_001-C-CD2", expected: "1PON-100524_001" },
      { input: "10musume-100524_01", expected: "10MU-100524_01" },
      { input: "caribbeancom-100524-001", expected: "CARIB-100524-001" },
      { input: "carib-100524_001", expected: "CARIB-100524-001" },
      { input: "100524_001-1pon", expected: "1PON-100524_001" },
      { input: "100524_001", expected: "100524_001" },
      { input: "100524-001", expected: "100524-001" },
    ];

    for (const { input, expected } of cases) {
      expect(extractNumber(input)).toBe(expected);
    }
  });

  it("extracts canonical numbers after stripping filename noise", () => {
    const cases = [
      { input: "ABC-123-C-CD1", expected: "ABC-123" },
      { input: "100524-001-DISC-02", expected: "100524-001" },
      { input: "ABC-123-中文字幕", expected: "ABC-123" },
      { input: "MNGS-051ch", expected: "MNGS-051" },
      { input: "FC2-PPV-123456-U", expected: "FC2-123456" },
      { input: "FC-123456", expected: "FC2-123456" },
      { input: "FC2-123456-1", expected: "FC2-123456" },
      { input: "FC2-123456-4", expected: "FC2-123456" },
      { input: "FC2-123456-前番", expected: "FC2-123456" },
      { input: "IDBD-905-4", expected: "IDBD-905" },
      { input: "IDBD-905-A", expected: "IDBD-905" },
      { input: "IDBD-905-H", expected: "IDBD-905" },
      { input: "123-456", expected: "123-456" },
      { input: "[FHD] 300MIUM-688", expected: "300MIUM-688" },
      { input: "[SD] MIDV-123", expected: "MIDV-123" },
      { input: "FHD_SD_ABP123", expected: "ABP-123" },
      { input: "FHD_SD_MIDV-123", expected: "MIDV-123" },
      { input: "FHD SD", expected: "" },
      { input: "SD-123", expected: "SD-123" },
      { input: "Tokyo-Hot-n1234", expected: "N1234" },
      { input: "Tokyo-Hot_n1234", expected: "N1234" },
      { input: "TOKYO-N12345", expected: "TOKYO-N12345" },
      { input: "btbtt12.com@SSIS-888", expected: "SSIS-888" },
      { input: "javdb.net_MIDV-123", expected: "MIDV-123" },
      { input: "hhd800.org-ABP-456", expected: "ABP-456" },
      { input: "www.98t.la@MEYD-911-U", expected: "MEYD-911" },
      { input: "javdb.cc_MIDV-123", expected: "MIDV-123" },
      { input: "thz.me-ABP-456", expected: "ABP-456" },
      { input: "test.xyz@SSIS-888", expected: "SSIS-888" },
      { input: "bt.top-WANZ-123", expected: "WANZ-123" },
      { input: "vip.vip_WWVR-01", expected: "WWVR-01" },
      { input: "[av.tv]@FC2-1234567", expected: "FC2-1234567" },
      { input: "1pon-100524_001.com@ABC-123", expected: "ABC-123" },
      { input: "av.tv@100524_001", expected: "100524_001" },
      { input: "ABC-123.compact", expected: "ABC-123" },
      { input: "甘えたいカラダ 真田まこと", expected: "" },
      { input: "sample", expected: "" },
    ];

    for (const { input, expected } of cases) {
      expect(extractNumber(input)).toBe(expected);
    }
  });
});

describe("parseFileInfo", () => {
  it("ignores configured literal tokens without changing the original file identity", () => {
    const filePath = "/tmp/[7SiS-001]+ ABF-252-CD2.mkv";

    expect(parseFileInfo("ABC-123-DISC2.mp4").part).toEqual({ number: 2, suffix: "-DISC2" });
    for (const [typed, expected] of [
      ["Getchu-item4056783", "GETCHU-4056783"],
      ["item4041234", "GETCHU-4041234"],
      ["FC2-PPV 1234567", "FC2-1234567"],
      ["FC2PPV_1234567", "FC2-1234567"],
    ] as const) {
      expect(parseFileInfo(filePath, [], { "7sis": typed }).number).toBe(expected);
    }
    const second = parseFileInfo("ABC-123-2.mp4");
    expect(withPartFromRun(second, ["ABC-123-2"]).part).toBeUndefined();
    expect(withPartFromRun(second, ["ABC-123-1", "ABC-123-2"]).part?.number).toBe(2);
    expect(withPartFromRun(second, ["ABC-123-2", "ABC-123-3"]).part).toBeUndefined();
    expect(parseFileInfo(filePath).number).toBe("7SIS-001");
    expect(parseFileInfo(filePath, ["[7sis-001]+"])).toMatchObject({
      filePath,
      fileName: "[7SiS-001]+ ABF-252-CD2",
      number: "ABF-252",
      part: {
        number: 2,
        suffix: "-CD2",
      },
    });
  });

  it("parses multipart suffixes and preserves their raw text", () => {
    expect(parseFileInfo("/tmp/1PON-100524_001-2.mp4")).toMatchObject({
      number: "1PON-100524_001",
      part: { number: 2, suffix: "-2" },
    });
    expect(parseFileInfo("/tmp/ABC-123-C-CD1.mkv")).toMatchObject({
      number: "ABC-123",
      isSubtitled: true,
      subtitleTag: "中文字幕",
      part: {
        number: 1,
        suffix: "-CD1",
      },
    });

    expect(parseFileInfo("/tmp/FC2-123456-1.mp4")).toMatchObject({
      number: "FC2-123456",
      part: {
        number: 1,
        suffix: "-1",
      },
    });

    expect(parseFileInfo("/tmp/www.98t.la@FC2-123456-1080p-FHD-1.mp4")).toMatchObject({
      number: "FC2-123456",
      part: {
        number: 1,
        suffix: "-1",
      },
      resolution: "1080P",
    });

    expect(parseFileInfo("/tmp/FC2-123456-前番.mp4")).toMatchObject({
      number: "FC2-123456",
      part: {
        number: 1,
        suffix: "-前番",
      },
    });

    expect(parseFileInfo("/tmp/ABC-123-PART1.MP4")).toMatchObject({
      extension: ".MP4",
      part: {
        number: 1,
        suffix: "-PART1",
      },
    });

    expect(parseFileInfo("/tmp/FC2-123456-1-中文字幕.mp4")).toMatchObject({
      number: "FC2-123456",
      isSubtitled: true,
      subtitleTag: "中文字幕",
      part: {
        number: 1,
        suffix: "-1",
      },
    });

    expect(parseFileInfo("/tmp/FC2-123456-4-中文字幕.mp4")).toMatchObject({
      number: "FC2-123456",
      isSubtitled: true,
      subtitleTag: "中文字幕",
      part: {
        number: 4,
        suffix: "-4",
      },
    });

    expect(parseFileInfo("/tmp/IDBD-905-4.mkv")).toMatchObject({
      number: "IDBD-905",
      part: {
        number: 4,
        suffix: "-4",
      },
    });

    expect(parseFileInfo("/tmp/IDBD-905-A.mkv")).toMatchObject({
      number: "IDBD-905",
      part: {
        number: 1,
        suffix: "-A",
      },
    });

    expect(parseFileInfo("/tmp/IDBD-905-D-中文字幕.mkv")).toMatchObject({
      number: "IDBD-905",
      isSubtitled: true,
      subtitleTag: "中文字幕",
      part: {
        number: 4,
        suffix: "-D",
      },
    });

    expect(parseFileInfo("/tmp/IDBD-905-H.mkv")).toMatchObject({
      number: "IDBD-905",
      part: {
        number: 8,
        suffix: "-H",
      },
    });

    expect(parseFileInfo("/tmp/IDBD-905-Z.mkv")).toMatchObject({
      number: "IDBD-905",
      part: {
        number: 26,
        suffix: "-Z",
      },
    });

    expect(parseFileInfo("/tmp/FC2-123456-縦ver ①.mp4")).toMatchObject({
      number: "FC2-123456",
      part: {
        number: 1,
        suffix: "-縦ver ①",
      },
    });

    expect(parseFileInfo("/tmp/FC2-123456-視角 ②.mp4")).toMatchObject({
      number: "FC2-123456",
      part: {
        number: 2,
        suffix: "-視角 ②",
      },
    });

    expect(parseFileInfo("/tmp/FC2-123456-③-中文字幕.mp4")).toMatchObject({
      number: "FC2-123456",
      isSubtitled: true,
      subtitleTag: "中文字幕",
      part: {
        number: 3,
        suffix: "-③",
      },
    });

    expect(
      expandScrapeRetryItems(
        [
          { id: "a", rootId: "r", relativePath: "ABC-123-A.mp4" },
          { id: "b", rootId: "r", relativePath: "ABC-123-B.mp4" },
          { id: "c", rootId: "r", relativePath: "FC2-123456-①.mp4" },
          { id: "d", rootId: "r", relativePath: "FC2-123456-②.mp4" },
        ],
        ["a"],
      ),
    ).toEqual(["a", "b"]);
    expect(
      expandScrapeRetryItems(
        [
          { id: "a", rootId: "r", relativePath: "ABC-123-A.mp4" },
          { id: "b", rootId: "r", relativePath: "ABC-123-B.mp4" },
          { id: "c", rootId: "r", relativePath: "FC2-123456-①.mp4" },
          { id: "d", rootId: "r", relativePath: "FC2-123456-②.mp4" },
        ],
        ["c"],
      ),
    ).toEqual(["c", "d"]);
    expect(
      expandScrapeRetryItems(
        [
          { id: "cd1", rootId: "r", relativePath: "ABC-300-CD1.mp4", status: "failed" },
          { id: "cd2", rootId: "r", relativePath: "ABC-300-CD2.mp4", status: "success" },
        ],
        ["cd1"],
      ),
    ).toEqual(["cd1", "cd2"]);
    for (const manualUrl of [undefined, "https://example.test/movie"]) {
      const unnamed = [
        { id: "one", rootId: "r", relativePath: "clip.mp4", manualUrl },
        { id: "two", rootId: "r", relativePath: "other.mp4", manualUrl },
      ];
      expect(expandScrapeRetryItems(unnamed, ["one"], ["clip", "other"])).toEqual(["one"]);
    }
    const scoped = [
      { id: "one", rootId: "r", relativePath: "ABC-123-CD1.mp4", manualUrl: "one" },
      { id: "two", rootId: "r", relativePath: "ABC-123-CD2.mp4", manualUrl: "one" },
      { id: "url", rootId: "r", relativePath: "ABC-123-CD3.mp4", manualUrl: "two" },
      { id: "dir", rootId: "r", relativePath: "other/ABC-123-CD2.mp4", manualUrl: "one" },
      { id: "root", rootId: "other", relativePath: "ABC-123-CD2.mp4", manualUrl: "one" },
    ];
    expect(expandScrapeRetryItems(scoped, ["one"])).toEqual(["one", "two"]);
  });

  it("distinguishes uncensored and subtitle suffixes and keeps resolution metadata", () => {
    expect(parseFileInfo("/tmp/ABC-123-U-1080p.mp4")).toMatchObject({
      number: "ABC-123",
      isUncensored: true,
      isSubtitled: false,
      resolution: "1080P",
    });

    expect(parseFileInfo("/tmp/ABC-123 - 800p.mp4")).toMatchObject({ number: "ABC-123", resolution: "800P" });

    expect(parseFileInfo("/tmp/ABC-123-UC.mp4")).toMatchObject({
      number: "ABC-123",
      isUncensored: true,
      filenameUncensoredChoice: "uncensored",
      isSubtitled: true,
      subtitleTag: "中文字幕",
    });
  });

  it("classifies cracked words and keeps short Latin flags bounded", () => {
    for (const input of ["/tmp/ABC-123-C-U.mp4", "/tmp/ABC-123-UMR.mp4", "/tmp/ABC-123-破解.mp4"]) {
      expect(parseFileInfo(input)).toMatchObject({
        number: "ABC-123",
        isUncensored: true,
        filenameUncensoredChoice: "umr",
        isSubtitled: false,
        subtitleTag: undefined,
        part: undefined,
      });
    }

    expect(parseFileInfo("/tmp/ABC-123-破解版本.mp4")).toMatchObject({
      filenameUncensoredChoice: "umr",
    });
    expect(parseFileInfo("/tmp/ABC-123-UMREMASTER.mp4")).toMatchObject({
      filenameUncensoredChoice: undefined,
    });

    expect(parseFileInfo("/tmp/ABC-123-U.mp4")).toMatchObject({
      filenameUncensoredChoice: "uncensored",
    });
  });

  it("uses configurable keyword lists for paths, classification and multipart code extraction", () => {
    const keywords: FilenameKeywords = {
      subtitleKeywords: ["HANZI", "字幕组"],
      umrKeywords: ["LTX", "restored", "[破解]+"],
      uncensoredKeywords: ["RAW", "无修正"],
      leakKeywords: ["LEAKED", "流出版"],
    };
    for (const [suffix, subtitled, choice] of [
      ["hanzi", true, undefined],
      ["字幕组", true, undefined],
      ["ltx", false, "umr"],
      ["restored", false, "umr"],
      ["[破解]+", false, "umr"],
      ["raw", false, "uncensored"],
      ["无修正", false, "uncensored"],
      ["leaked", false, "leak"],
      ["流出版", false, "leak"],
      ["RAW-LEAKED-restored-HANZI", true, "umr"],
      ["RAW-LEAKED", false, "leak"],
    ] as const) {
      for (const filePath of [`/tmp/ABC-123-A-${suffix}.mp4`, `/tmp/${suffix}/ABC-123-A.mp4`]) {
        expect(parseFileInfo(filePath, [], {}, keywords)).toMatchObject({
          filePath,
          number: "ABC-123",
          isSubtitled: subtitled,
          filenameUncensoredChoice: choice,
          isUncensored: Boolean(choice),
          part: { number: 1, suffix: "-A" },
        });
      }
    }
    expect(parseFileInfo("/tmp/RAWEST/LTXPREFIX/ABC-123.mp4", [], {}, keywords)).toMatchObject({
      isUncensored: false,
      filenameUncensoredChoice: undefined,
    });
    expect(parseFileInfo("/tmp/FC2-123456-②-restored-HANZI.mp4", [], {}, keywords)).toMatchObject({
      number: "FC2-123456",
      isSubtitled: true,
      filenameUncensoredChoice: "umr",
      part: { number: 2, suffix: "-②" },
    });
    expect(parseFileInfo("/tmp/ABC-123-U-中文字幕-破解-流出.mp4", [], {}, keywords)).toMatchObject({
      isSubtitled: false,
      isUncensored: false,
      filenameUncensoredChoice: undefined,
    });
    const empty: FilenameKeywords = { subtitleKeywords: [], umrKeywords: [], uncensoredKeywords: [], leakKeywords: [] };
    expect(parseFileInfo("/tmp/ABC-123-UC-破解-流出.mp4", [], {}, empty)).toMatchObject({
      number: "ABC-123",
      isSubtitled: false,
      isUncensored: false,
      filenameUncensoredChoice: undefined,
    });
  });

  it("recognizes expanded subtitle markers in filenames", () => {
    for (const input of [
      "/tmp/ABC-123-中文字幕.mp4",
      "/tmp/ABC-123_中文字幕.mkv",
      "/tmp/ABC-123中字.mp4",
      "/tmp/ABC-123-CHS.mp4",
    ]) {
      expect(parseFileInfo(input)).toMatchObject({
        number: "ABC-123",
        isSubtitled: true,
        subtitleTag: "中文字幕",
      });
    }

    expect(parseFileInfo("/tmp/MNGS-051ch.mp4")).toMatchObject({
      number: "MNGS-051",
      isSubtitled: true,
      subtitleTag: "中文字幕",
    });

    expect(parseFileInfo("/tmp/ABC-123-中文字幕.mp4")).toMatchObject({
      isUncensored: false,
    });

    for (const input of [
      "/tmp/ABC-123-中英字幕.mp4",
      "/tmp/ABC-123-繁中.mp4",
      "/tmp/ABC-123-CHT.mp4",
      "/tmp/ABC-123-SUB.mp4",
    ]) {
      expect(parseFileInfo(input)).toMatchObject({
        number: "ABC-123",
        isSubtitled: false,
        subtitleTag: undefined,
      });
    }
  });

  it("does not misread numeric identifiers as bare multipart suffixes", () => {
    expect(parseFileInfo("/tmp/MFC-2001.mp4")).toMatchObject({
      number: "MFC-2001",
      part: undefined,
    });

    expect(parseFileInfo("/tmp/AFC-2001.mp4")).toMatchObject({
      number: "AFC-2001",
      part: undefined,
    });

    expect(parseFileInfo("/tmp/123-456.mp4")).toMatchObject({
      number: "123-456",
      part: undefined,
    });

    expect(parseFileInfo("/tmp/FC2-123456-10.mp4")).toMatchObject({
      number: "FC2-123456",
      part: undefined,
    });

    expect(parseFileInfo("/tmp/IDBD-905-12.mkv")).toMatchObject({
      number: "IDBD-905",
      part: undefined,
    });

    expect(parseFileInfo("/tmp/ABP-123A.mp4")).toMatchObject({
      number: "ABP-123A",
      part: undefined,
    });

    expect(parseFileInfo("/tmp/IDBD-905-E.mp4")).toMatchObject({
      number: "IDBD-905",
      part: {
        number: 5,
        suffix: "-E",
      },
    });

    expect(parseFileInfo("/tmp/FC2-123456-标题①.mp4")).toMatchObject({
      number: "FC2-123456",
      part: undefined,
    });

    expect(parseFileInfo("/tmp/H0930-gol205.mp4")).toMatchObject({
      number: "H0930-GOL205",
      part: undefined,
    });
  });
});
