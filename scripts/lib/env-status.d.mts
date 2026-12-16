export type EnvState = 'set' | 'empty' | 'placeholder' | 'not set';
export function envStatus(example: string, text: string | null): Array<{ name: string; state: EnvState }>;
export function notSet(files: Array<Array<{ name: string; state: EnvState }>>, wanted: string[]): string[];
