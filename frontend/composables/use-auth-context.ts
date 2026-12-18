import type { CookieRef } from "nuxt/app";
import type { PublicApi } from "~~/lib/api/public";
import type { UserOut } from "~~/lib/api/types/data-contracts";
import type { UserClient } from "~~/lib/api/user";
import {
  clearStoredLocalSession,
  normalizeBearerToken,
  readStoredLocalSession,
  writeStoredLocalSession,
  type StoredLocalSession,
} from "~~/nimi/local-session";

export interface IAuthContext {
  get token(): boolean | null;
  get bearerToken(): string;
  get attachmentToken(): string | null;

  /**
   * The current user object for the session. This is undefined if the session is not authorized.
   */
  user?: UserOut;

  /**
   * Returns true if the session is authorized.
   */
  isAuthorized(): boolean;

  /**
   * Applies a locally provisioned Nimi desktop session token pair.
   */
  setLocalSession(session: StoredLocalSession): void;

  /**
   * Invalidates the session by removing cookies and local bearer tokens.
   */
  invalidateSession(): void;

  /**
   * Logs out the user and calls the invalidateSession method.
   */
  logout(api: UserClient): ReturnType<UserClient["user"]["logout"]>;

  /**
   * Logs in the user and sets the authorization context via cookies and local bearer storage.
   */
  login(api: PublicApi, email: string, password: string, stayLoggedIn: boolean): ReturnType<PublicApi["login"]>;
}

class AuthContext implements IAuthContext {
  private static _instance?: AuthContext;

  private static readonly cookieTokenKey = "hb.auth.session";
  private static readonly cookieAttachmentTokenKey = "hb.auth.attachment_token";

  user?: UserOut;
  private _token: CookieRef<string | null>;
  private _attachmentToken: CookieRef<string | null>;

  get bearerToken(): string {
    return readStoredLocalSession()?.token ?? "";
  }

  get token() {
    // @ts-expect-error sometimes it's a boolean I guess?
    const cookieAuthed = this._token.value === "true" || this._token.value === true;
    return cookieAuthed || Boolean(this.bearerToken);
  }

  get attachmentToken() {
    return this._attachmentToken.value || readStoredLocalSession()?.attachmentToken || null;
  }

  private constructor(token: string, attachmentToken: string) {
    this._token = useCookie(token);
    this._attachmentToken = useCookie(attachmentToken);
  }

  static get instance() {
    if (!this._instance) {
      this._instance = new AuthContext(AuthContext.cookieTokenKey, AuthContext.cookieAttachmentTokenKey);
    }

    return this._instance;
  }

  isExpired() {
    return !this.token;
  }

  isAuthorized() {
    console.debug("isAuthorized", this.token);
    return this.token;
  }

  setLocalSession(session: StoredLocalSession) {
    writeStoredLocalSession(session);
    this._token.value = "true";
    this._attachmentToken.value = session.attachmentToken;
  }

  invalidateSession() {
    this.user = undefined;
    clearStoredLocalSession();

    // Delete the cookies
    this._token.value = null;
    this._attachmentToken.value = null;
    console.log("Session invalidated");
  }

  async login(api: PublicApi, email: string, password: string, stayLoggedIn: boolean) {
    const r = await api.login(email, password, stayLoggedIn);

    if (!r.error) {
      const expiresAt = new Date(r.data.expiresAt);
      this._token = useCookie(AuthContext.cookieTokenKey);
      this._attachmentToken = useCookie(AuthContext.cookieAttachmentTokenKey, {
        expires: expiresAt,
      });
      this._attachmentToken.value = r.data.attachmentToken;
      if (r.data.token) {
        writeStoredLocalSession({
          token: normalizeBearerToken(r.data.token),
          attachmentToken: r.data.attachmentToken ?? "",
          expiresAt: typeof r.data.expiresAt === "string" ? r.data.expiresAt : expiresAt.toISOString(),
        });
      }
    }

    return r;
  }

  async logout(api: UserClient) {
    const r = await api.user.logout();
    this.invalidateSession();
    return r;
  }
}

export function useAuthContext(): IAuthContext {
  return AuthContext.instance;
}
