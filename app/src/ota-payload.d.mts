export function manifestPayload(m: {
  version: string;
  url: string;
  sha256: string;
  minNativeVersion?: string;
  rolloutPercent?: number;
}): string;
