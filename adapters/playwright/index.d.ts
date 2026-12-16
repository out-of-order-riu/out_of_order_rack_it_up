// Public types for @outoforder/playwright (the bundle in dist/ is built from index.ts).
import type { PlaywrightTestArgs, PlaywrightTestOptions, PlaywrightWorkerArgs, PlaywrightWorkerOptions, TestType } from '@playwright/test';

export { expect } from '@playwright/test';

export interface OooOperation {
  id: string;
  method: 'GET' | 'HEAD';
  /** Literal URL path, no origin and no query string. */
  path: string;
  /** Query parameters that must equal these values for a request to match. */
  query?: Record<string, string>;
}

/** What the fixture needs from a manifest case. In a coordinated run the manifest's own copy is used instead. */
export interface OooCase {
  operations: OooOperation[];
  pair: { earlier: string; later: string };
  renderSignal?: string;
  timing?: { pendingTimeoutMs?: number; releaseGapMs?: number };
}

export interface OooFixture {
  /** Wait until the declared read has left the page (and, when instrumented, is being held). */
  pending(id: string): Promise<void>;
  /** Call once the later result is visible. In reverse order the earlier reply is released only after this. */
  rendered(): Promise<void>;
  /** Wait until both declared responses reached the page. */
  settled(): Promise<void>;
}

export declare const test: TestType<PlaywrightTestArgs & PlaywrightTestOptions & { ooo: OooFixture; oooCase: OooCase | undefined }, PlaywrightWorkerArgs & PlaywrightWorkerOptions>;
