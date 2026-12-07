export const LABEL: string;
export interface StartArgs { open: boolean; controlPlaneConfig?: string; runnerConfig?: string }
export interface ServiceOptions { node: string; root: string; home: string; path: string; controlPlaneConfig?: string; runnerConfig?: string }
export function startArgs(argv: string[]): StartArgs;
export function logFile(home: string): string;
export function launchAgentPlist(o: ServiceOptions): string;
export function systemdUnit(o: ServiceOptions): string;
export function serviceFor(platform: string, osHome: string): { kind: 'launchd' | 'systemd'; file: string };
export function restartLaunchd(o: { launchctl: (argv: string[]) => string; sleep: (ms: number) => void; domain: string; file: string; write: () => void }): string;
