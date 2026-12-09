export function sandboxHostError(platform: NodeJS.Platform, providers: string[]): string | null {
  if (platform === 'linux' || platform === 'darwin') return null;
  if (platform !== 'win32') return `no supported sandbox on ${platform}`;
  const reasons = [
    'Start Runner Next inside WSL2 with Linux Node, git, bwrap and socat.',
    'The native Windows runner requires a Windows command backend.',
  ];
  if (providers.includes('claude')) reasons.push('The claude shell sandbox requires WSL2 on Windows.');
  if (providers.includes('codex')) reasons.push('Native codex job execution is disabled until its filesystem and network restrictions are verified end to end.');
  return reasons.join(' ');
}

export function requireSandboxHost(providers: string[]): void {
  const reason = sandboxHostError(process.platform, providers);
  if (reason) throw Object.assign(new Error(`sandbox_available: ${reason}`), { code: 'sandbox_available' });
}
