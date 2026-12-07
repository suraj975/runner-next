/** Secrets the runner uses itself, which can be saved from Settings as well as set in runner.env (plan 35). */
export const RUNNER_CONNECTION_SECRETS = ['GITHUB_TOKEN', 'AZURE_DEVOPS_EXT_PAT', 'PREVIEW_LOGIN_EMAIL', 'PREVIEW_LOGIN_PASSWORD'] as const;
