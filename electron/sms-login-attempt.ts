export type ShopLoginAttemptMode = 'password' | 'sms';
export type ShopLoginAttempt = {
  shopId: string;
  accountKey: string;
  mode: ShopLoginAttemptMode;
  attemptId: string;
  expiresAt: number;
};

/** One-use, globally serialized login proof; it never stores OTP or browser credentials. */
export class SmsLoginAttempts {
  private current?: ShopLoginAttempt;

  issue(
    shopId: string,
    attemptId: string,
    now = Date.now(),
    ttlMs = 10 * 60_000,
    accountKey = '',
    mode: ShopLoginAttemptMode = 'sms',
  ): void {
    this.current = { shopId, attemptId, expiresAt: now + ttlMs, accountKey, mode };
  }

  isValid(
    shopId: string,
    attemptId: string | undefined,
    now = Date.now(),
    accountKey?: string,
    mode?: ShopLoginAttemptMode,
  ): boolean {
    return Boolean(
      attemptId &&
        this.current &&
        this.current.shopId === shopId &&
        this.current.attemptId === attemptId &&
        this.current.expiresAt >= now &&
        (accountKey === undefined || this.current.accountKey === accountKey) &&
        (mode === undefined || this.current.mode === mode),
    );
  }

  /** Consume synchronously before any await so concurrent/replayed checks fail. */
  consume(
    shopId: string,
    attemptId: string | undefined,
    now = Date.now(),
    accountKey?: string,
    mode?: ShopLoginAttemptMode,
  ): boolean {
    if (!this.isValid(shopId, attemptId, now, accountKey, mode)) return false;
    this.current = undefined;
    return true;
  }

  clear(): void {
    this.current = undefined;
  }
}
