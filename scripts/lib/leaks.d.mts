export interface Leak { file: string; line: number; kind: 'home_path' | 'private_ip' | 'email' | 'token' | 'denied_word'; text: string }
export function leaksIn(file: string, text: string, denyWords: string[]): Leak[];
