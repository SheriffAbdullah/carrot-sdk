export interface PrinterProfile {
  readonly id: number;
  readonly name: string;
  readonly types: readonly string[];
  readonly bluetoothPrefixes: readonly string[];
  readonly dpi: number;
  readonly widthDots: number;
  readonly widthMm: number;
  readonly densityLevels: readonly number[];
  readonly paperFeedDots: number;
  readonly paperTypes: readonly string[];
  readonly supportsSpeed: boolean;
  readonly supportsGray: boolean;
  readonly supportsLabel: boolean;
}

export const P1_PROFILE: PrinterProfile = {
  id: 57,
  name: 'P1',
  types: ['P1_JPHL48D', 'P1_JPHL48DZJ'],
  bluetoothPrefixes: ['PPP1_'],
  dpi: 203,
  widthDots: 384,
  widthMm: 48,
  densityLevels: [0, 1, 2],
  paperFeedDots: 80,
  paperTypes: ['roll'],
  supportsSpeed: false,
  supportsGray: false,
  supportsLabel: false,
};

const PROFILES: readonly PrinterProfile[] = [P1_PROFILE];

export function profileForModel(model: string): PrinterProfile | undefined {
  return PROFILES.find((p) => p.types.includes(model));
}
