import * as vscode from 'vscode';

const SECRET_KEY = 'readerBuddy.cookie';
const LEGACY_SECRET_KEY = 'fanqie.cookie';

/** 登录 Cookie 属于敏感凭证，只存放在本机加密的 SecretStorage 中。 */
export class CookieStore {
  constructor(private readonly secrets: vscode.SecretStorage) {}

  async get(): Promise<string | undefined> {
    const value = (await this.secrets.get(SECRET_KEY)) ?? (await migrate(this.secrets));
    return value && value.trim().length > 0 ? value.trim() : undefined;
  }

  async set(cookie: string): Promise<void> {
    await this.secrets.store(SECRET_KEY, cookie.trim());
  }

  async clear(): Promise<void> {
    await this.secrets.delete(SECRET_KEY);
    await this.secrets.delete(LEGACY_SECRET_KEY);
  }
}

/** 旧版本的 Cookie 迁移到新 key，迁移后删除旧值。 */
async function migrate(secrets: vscode.SecretStorage): Promise<string | undefined> {
  const legacy = await secrets.get(LEGACY_SECRET_KEY);
  if (!legacy) {
    return undefined;
  }

  await secrets.store(SECRET_KEY, legacy);
  await secrets.delete(LEGACY_SECRET_KEY);
  return legacy;
}
