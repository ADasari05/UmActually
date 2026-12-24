// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { extractTranscriptSegmentsFromDom } from '@/lib/youtube/captions';

describe('extractTranscriptSegmentsFromDom', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('extracts modern 2026 <transcript-segment-view-model> entries', () => {
    document.body.innerHTML = `
      <transcript-segment-view-model>
        <div class="ytwTranscriptSegmentViewModelTimestamp">0:01</div>
        <span role="text">All right, so here we are,   in front of the elephants</span>
      </transcript-segment-view-model>
      <transcript-segment-view-model>
        <div class="ytwTranscriptSegmentViewModelTimestamp">0:07</div>
        <span role="text">really long trunks</span>
      </transcript-segment-view-model>
    `;

    expect(extractTranscriptSegmentsFromDom(document)).toEqual([
      {
        startSec: 1,
        durationSec: 6,
        text: 'All right, so here we are, in front of the elephants',
      },
      {
        startSec: 7,
        durationSec: 5,
        text: 'really long trunks',
      },
    ]);
  });

  it('falls back to legacy <ytd-transcript-segment-renderer> entries', () => {
    document.body.innerHTML = `
      <ytd-transcript-segment-renderer>
        <div class="segment-timestamp">1:02</div>
        <div class="segment-text">Legacy segment one</div>
      </ytd-transcript-segment-renderer>
      <ytd-transcript-segment-renderer>
        <div class="segment-timestamp">1:30</div>
        <div class="segment-text">Legacy segment two</div>
      </ytd-transcript-segment-renderer>
    `;

    expect(extractTranscriptSegmentsFromDom(document)).toEqual([
      { startSec: 62, durationSec: 15, text: 'Legacy segment one' },
      { startSec: 90, durationSec: 5, text: 'Legacy segment two' },
    ]);
  });
});
