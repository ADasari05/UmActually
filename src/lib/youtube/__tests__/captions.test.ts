import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MAX_BLOCK_CHARS,
  buildJson3CaptionUrl,
  chunkCaptionSegments,
  extractPlayerResponseFromHtml,
  fetchCaptionSegments,
  fetchWatchPagePlayerResponse,
  findBlockIndexForTime,
  formatTimestamp,
  getBlockIndexForTime,
  parseJson3Captions,
  parseTimestampLabel,
  parseXmlCaptions,
  selectEnglishCaptionTrack,
  type YouTubeCaptionTrack,
} from '@/lib/youtube/captions';

describe('YouTube captions utilities', () => {
  it('extracts ytInitialPlayerResponse from HTML including braces inside strings', () => {
    const html = `
      <html><script>
        var ytInitialPlayerResponse = {"videoDetails":{"videoId":"abc123","title":"Test {brace} \\"quoted\\""},"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=abc123","languageCode":"en"}]}}};
        var other = {};
      </script></html>
    `;
    const result = extractPlayerResponseFromHtml(html);
    expect(result?.videoDetails?.videoId).toBe('abc123');
    expect(result?.videoDetails?.title).toBe('Test {brace} "quoted"');
    expect(result?.captions?.playerCaptionsTracklistRenderer?.captionTracks).toHaveLength(1);

    expect(extractPlayerResponseFromHtml('<html>no response here</html>')).toBeNull();
    expect(extractPlayerResponseFromHtml('var ytInitialPlayerResponse = {bad json};')).toBeNull();
  });

  it('selects English caption tracks with manual exact en preferred over variants and ASR', () => {
    const asrGb: YouTubeCaptionTrack = {
      baseUrl: 'https://www.youtube.com/api/timedtext?v=1&lang=en-GB&kind=asr',
      languageCode: 'en-GB',
      kind: 'asr',
    };
    const asrEn: YouTubeCaptionTrack = {
      baseUrl: 'https://www.youtube.com/api/timedtext?v=1&lang=en&kind=asr',
      languageCode: 'en',
      kind: 'asr',
    };
    const manualUs: YouTubeCaptionTrack = {
      baseUrl: 'https://www.youtube.com/api/timedtext?v=1&lang=en-US',
      languageCode: 'en-US',
    };
    const manualEn: YouTubeCaptionTrack = {
      baseUrl: 'https://www.youtube.com/api/timedtext?v=1&lang=en',
      languageCode: 'en',
    };
    const spanish: YouTubeCaptionTrack = {
      baseUrl: 'https://www.youtube.com/api/timedtext?v=1&lang=es',
      languageCode: 'es',
    };

    const wrap = (tracks: YouTubeCaptionTrack[]) => ({
      captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } },
    });

    expect(selectEnglishCaptionTrack(wrap([spanish, asrGb, asrEn, manualUs, manualEn]))).toEqual(
      manualEn,
    );
    expect(selectEnglishCaptionTrack(wrap([spanish, asrGb, asrEn, manualUs]))).toEqual(manualUs);
    expect(selectEnglishCaptionTrack(wrap([spanish, asrGb, asrEn]))).toEqual(asrEn);
    expect(selectEnglishCaptionTrack(wrap([spanish, asrGb]))).toEqual(asrGb);
    expect(selectEnglishCaptionTrack(wrap([spanish]))).toBeNull();
    expect(selectEnglishCaptionTrack(null)).toBeNull();
  });

  it('builds a json3 caption URL preserving existing params', () => {
    const url = buildJson3CaptionUrl('https://www.youtube.com/api/timedtext?v=abc&lang=en');
    expect(url).toContain('v=abc');
    expect(url).toContain('lang=en');
    expect(url).toContain('fmt=json3');
  });

  it('parses json3 captions into normalized sorted segments', () => {
    const raw = {
      events: [
        { tStartMs: 5000, dDurationMs: 2500, segs: [{ utf8: 'Second ' }, { utf8: 'line\n' }] },
        { tStartMs: 1000, dDurationMs: 1500, segs: [{ utf8: '  First   claim  ' }] },
        { tStartMs: 2000, dDurationMs: 500, segs: [{ utf8: '   \n  ' }] },
        { tStartMs: 3000 },
      ],
    };
    expect(parseJson3Captions(raw)).toEqual([
      { startSec: 1, durationSec: 1.5, text: 'First claim' },
      { startSec: 5, durationSec: 2.5, text: 'Second line' },
    ]);
  });

  it('parses legacy <text> and v3 <p>/<s> XML captions with entity decoding', () => {
    const legacyXml = `
      <transcript>
        <text start="12.5" dur="3.2">Earth&apos;s &quot;average&quot; temp &amp; CO&#39;s role &lt;1&gt;</text>
        <text start="2.0" dur="1.5">   </text>
        <text start="5.0" dur="2.0">Line&#x20;one</text>
      </transcript>
    `;
    expect(parseXmlCaptions(legacyXml)).toEqual([
      { startSec: 5, durationSec: 2, text: 'Line one' },
      { startSec: 12.5, durationSec: 3.2, text: `Earth's "average" temp & CO's role <1>` },
    ]);

    const v3Xml = `
      <timedtext format="3"><body>
        <p t="4000" d="2000"><s>Hello</s> <s>world &amp; friends</s></p>
      </body></timedtext>
    `;
    expect(parseXmlCaptions(v3Xml)).toEqual([
      { startSec: 4, durationSec: 2, text: 'Hello world & friends' },
    ]);
  });

  it('formats timestamps, computes block indices, and chunks sparse blocks cleanly', () => {
    expect(formatTimestamp(-5)).toBe('00:00');
    expect(formatTimestamp(189)).toBe('03:09');
    expect(formatTimestamp(3902)).toBe('1:05:02');

    expect(getBlockIndexForTime(-10)).toBe(0);
    expect(getBlockIndexForTime(899)).toBe(0);
    expect(getBlockIndexForTime(900)).toBe(1);
    expect(getBlockIndexForTime(2700)).toBe(3);

    const blocks = chunkCaptionSegments([
      { startSec: 3902, durationSec: 5, text: 'One hour in' },
      { startSec: 10, durationSec: 4, text: 'Opening claim' },
      { startSec: 120, durationSec: 6, text: 'Second claim' },
    ]);

    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.blockIndex).toBe(0);
    expect(blocks[0]?.startSec).toBe(10);
    expect(blocks[0]?.endSec).toBe(126);
    expect(blocks[0]?.formattedText).toBe('[00:10] Opening claim\n[02:00] Second claim');

    expect(blocks[1]?.blockIndex).toBe(4);
    expect(blocks[1]?.formattedText).toBe('[1:05:02] One hour in');
  });

  it('fetches JSON3 captions and falls back to XML parsing when response is XML', async () => {
    const track: YouTubeCaptionTrack = {
      baseUrl: 'https://www.youtube.com/api/timedtext?v=abc',
      languageCode: 'en',
    };

    const jsonFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Hi' }] }] })),
    );
    expect(await fetchCaptionSegments(track, jsonFetch)).toEqual([
      { startSec: 0, durationSec: 1, text: 'Hi' },
    ]);
    expect(jsonFetch).toHaveBeenCalledWith(
      expect.stringContaining('fmt=json3'),
      { credentials: 'same-origin' },
    );

    const xmlFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('<transcript><text start="3" dur="2">Fallback</text></transcript>'),
    );
    expect(await fetchCaptionSegments(track, xmlFetch)).toEqual([
      { startSec: 3, durationSec: 2, text: 'Fallback' },
    ]);
  });

  it('fetches and extracts ytInitialPlayerResponse from the watch page HTML', async () => {
    const html =
      '<script>var ytInitialPlayerResponse = {"videoDetails":{"videoId":"id&1","title":"Watch Page"}};</script>';
    const okFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response(html));
    const parsed = await fetchWatchPagePlayerResponse('id&1', okFetch);
    expect(okFetch).toHaveBeenCalledWith(
      'https://www.youtube.com/watch?v=id%261',
      { credentials: 'same-origin' },
    );
    expect(parsed?.videoDetails?.title).toBe('Watch Page');

    const failFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('err', { status: 404 }));
    expect(await fetchWatchPagePlayerResponse('missing', failFetch)).toBeNull();
  });

  it('subdivides dense transcript windows exceeding maxBlockChars and finds active block by time', () => {
    const dense = Array.from({ length: 10 }, (_, idx) => ({
      startSec: idx * 20,
      durationSec: 10,
      text: 'Word '.repeat(30).trim(),
    }));

    const blocks = chunkCaptionSegments(dense, 900, 500);
    expect(blocks.length).toBeGreaterThan(2);
    expect(blocks.every((b, idx) => b.blockIndex === idx)).toBe(true);
    expect(blocks.every((b) => b.formattedText.length <= 500)).toBe(true);

    const targetBlock = blocks[1]!;
    expect(findBlockIndexForTime(blocks, targetBlock.startSec + 1)).toBe(targetBlock.blockIndex);
    expect(findBlockIndexForTime(blocks, 9999)).toBe(blocks[blocks.length - 1]!.blockIndex);
    expect(findBlockIndexForTime([], 50)).toBe(0);
  });

  it('defaults maxBlockChars to 3000 and splits a dense 7.5-minute transcript into sequential blocks', () => {
    expect(DEFAULT_MAX_BLOCK_CHARS).toBe(3_000);
    // ~9,500 chars across 7.5 minutes (450s)
    const dense = Array.from({ length: 150 }, (_, idx) => ({
      startSec: idx * 3,
      durationSec: 3,
      text: 'The trade truce extension affects tariffs and manufacturing output.',
    }));

    const blocks = chunkCaptionSegments(dense);
    expect(blocks.length).toBeGreaterThanOrEqual(3);
    expect(blocks.every((b, idx) => b.blockIndex === idx)).toBe(true);
    expect(blocks.every((b) => b.formattedText.length <= DEFAULT_MAX_BLOCK_CHARS)).toBe(true);
  });

  it('parses YouTube transcript timestamp labels into seconds', () => {
    expect(parseTimestampLabel('0:01')).toBe(1);
    expect(parseTimestampLabel('12:34')).toBe(754);
    expect(parseTimestampLabel('1:05:02')).toBe(3902);
    expect(parseTimestampLabel('bad')).toBeNull();
    expect(parseTimestampLabel('12')).toBeNull();
  });
});
