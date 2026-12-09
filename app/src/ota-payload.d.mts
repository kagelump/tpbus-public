export function manifestPayload(m: {
  version: string;
  url: string;
  sha256: string;
  minNativeVersion?: string;
  rolloutPercent?: number;
}): string;
export function platformPayload(m: {
  version: string;
  url: string;
  sha256: string;
  minNativeVersion?: string;
  rolloutPercent?: number;
  minNativeByPlatform?: { ios?: string; android?: string };
}): string;
