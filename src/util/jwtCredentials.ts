/*
 *     Copyright 2011-2020 Couchbase, Inc.
 *
 *   Licensed under the Apache License, Version 2.0 (the "License");
 *   you may not use this file except in compliance with the License.
 *   You may obtain a copy of the License at
 *
 *       http://www.apache.org/licenses/LICENSE-2.0
 *
 *   Unless required by applicable law or agreed to in writing, software
 *   distributed under the License is distributed on an "AS IS" BASIS,
 *   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *   See the License for the specific language governing permissions and
 *   limitations under the License.
 */
import * as https from "https";
import { logger } from "../logger/logger";

export type OAuthClientAuthMethod = "client_secret_basic" | "client_secret_post";
export type OAuthTargetParameter = "audience" | "resource";

/** What an OAuth 2.0 (JWT) connection saves. The client secret is kept in the secret store, not here. */
export interface OAuthSettings {
    readonly tokenEndpoint: string;
    readonly clientId: string;
    readonly clientAuthMethod?: OAuthClientAuthMethod;
    // Space-separated, sent only when set
    readonly scope?: string;
    readonly targetParameter?: OAuthTargetParameter;
    readonly targetValue?: string;
}

export interface AccessToken {
    readonly token: string;
    // Milliseconds since the epoch, from the token's exp claim
    readonly expiresAt: number;
}

export interface TokenRequest {
    readonly url: URL;
    readonly headers: Record<string, string>;
    readonly body: string;
}

export type TokenPost = (request: TokenRequest) => Promise<{ status: number; body: string }>;

const REQUEST_TIMEOUT_MS = 15000;

const formEncode = (value: string): string =>
    encodeURIComponent(value).replace(/%20/g, "+").replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

const tokenEndpoint = (value: string | undefined): URL => {
    let url: URL;
    try {
        url = new URL(value ?? "");
    } catch {
        throw new Error("Enter a valid HTTPS OAuth token endpoint.");
    }
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.hash) {
        throw new Error("Enter a valid HTTPS OAuth token endpoint without embedded credentials or a fragment.");
    }
    return url;
};

/** The client credentials grant request (RFC 6749 section 4.4) for these settings. Throws a readable error for bad input. */
export const buildTokenRequest = (settings: OAuthSettings, secret: string | undefined): TokenRequest => {
    const url = tokenEndpoint(settings.tokenEndpoint);
    const clientId = settings.clientId?.trim();
    if (!clientId || !secret) {
        throw new Error("Enter the OAuth client ID and client secret.");
    }
    const headers: Record<string, string> = {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
    };
    const body = ["grant_type=client_credentials"];
    if (settings.clientAuthMethod === "client_secret_post") {
        body.push(`client_id=${formEncode(clientId)}`, `client_secret=${formEncode(secret)}`);
    } else {
        // RFC 6749 section 2.3.1: form-encode both parts before joining them for HTTP Basic
        headers.Authorization = `Basic ${Buffer.from(`${formEncode(clientId)}:${formEncode(secret)}`).toString("base64")}`;
    }
    if (settings.scope?.trim()) {
        body.push(`scope=${formEncode(settings.scope.trim())}`);
    }
    if (settings.targetParameter) {
        if (settings.targetParameter !== "audience" && settings.targetParameter !== "resource") {
            throw new Error("Choose audience or resource as the OAuth target parameter.");
        }
        const value = settings.targetValue?.trim();
        if (!value) {
            throw new Error(`Enter the OAuth ${settings.targetParameter} value.`);
        }
        if (settings.targetParameter === "resource") {
            let resource: URL | undefined;
            try {
                resource = new URL(value);
            } catch {
                resource = undefined;
            }
            if (!resource || resource.hash) {
                throw new Error("Enter an absolute resource URI without a fragment.");
            }
        }
        body.push(`${settings.targetParameter}=${formEncode(value)}`);
    }
    return { url, headers, body: body.join("&") };
};

/** Reads the expiry of a signed JWT. The cluster verifies the signature; this only needs to know when to renew. */
export const parseAccessToken = (value: unknown): AccessToken => {
    const token = typeof value === "string" ? value.trim() : "";
    let expiresAt: number;
    try {
        const parts = token.split(".");
        if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
            throw new Error();
        }
        const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
        if (typeof claims?.exp !== "number" || !Number.isFinite(claims.exp)) {
            throw new Error();
        }
        expiresAt = claims.exp * 1000;
    } catch {
        throw new Error("Expected a signed JWT access token with an expiration (exp) claim.");
    }
    if (expiresAt <= Date.now()) {
        throw new Error("The OAuth access token has already expired. Check the identity provider's clock and token lifetime.");
    }
    return { token, expiresAt };
};

// Verifies the identity provider's certificate even while CouchbaseRestAPI has NODE_TLS_REJECT_UNAUTHORIZED off,
// and never follows redirects, so the client secret is only sent to the configured endpoint.
const httpsPost: TokenPost = (request) => new Promise((resolve, reject) => {
    const req = https.request(request.url, {
        method: "POST",
        headers: { ...request.headers, "Content-Length": Buffer.byteLength(request.body).toString() },
        timeout: REQUEST_TIMEOUT_MS,
        rejectUnauthorized: true,
    }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", reject);
    req.end(request.body);
});

/** Gets an access token from the identity provider with the client credentials grant. */
export const requestAccessToken = async (settings: OAuthSettings, secret: string | undefined, post: TokenPost = httpsPost): Promise<AccessToken> => {
    const request = buildTokenRequest(settings, secret);
    let response: { status: number; body: string };
    try {
        response = await post(request);
    } catch (err) {
        logger.debug(`OAuth token request failed: ${err}`);
        throw new Error(`Could not reach the OAuth token endpoint ${request.url.origin}. Check the URL and its certificate.`);
    }
    if (response.status !== 200) {
        // Error responses carry an error code, never a token, so they are safe to show
        let detail = "";
        try {
            const error = JSON.parse(response.body);
            if (typeof error?.error === "string") {
                detail = ` (${error.error}${typeof error.error_description === "string" ? `: ${error.error_description}` : ""})`;
            }
        } catch {
            // Not JSON
        }
        throw new Error(`The OAuth token endpoint returned HTTP ${response.status}${detail}. Check the client credentials, audience and application grant.`);
    }
    let accessToken: unknown;
    try {
        accessToken = JSON.parse(response.body)?.access_token;
    } catch {
        accessToken = undefined;
    }
    if (typeof accessToken !== "string" || !accessToken) {
        throw new Error("The OAuth token response did not contain an access token.");
    }
    return parseAccessToken(accessToken);
};

const MIN_RETRY_MS = 1000;
const MAX_RETRY_MS = 15000;
// Time left on the old token when renewal starts: a slow token request (up to its 15 s timeout) plus clock skew
const RENEW_MARGIN_MS = 30000;
// Longest delay setTimeout accepts (about 24.8 days); a longer one fires at once
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Keeps one connection on a valid access token. It renews the token when 80% of its lifetime has passed, or
 * 30 seconds before it expires if that is sooner (but never before half its lifetime), and hands each new
 * token to onRefresh (the SDK connection's updateCredentials); REST calls read current().
 */
export class JwtSession {
    private timer: NodeJS.Timeout | undefined;
    private running = false;
    private refreshFailed = false;

    constructor(
        public readonly connectionId: string,
        private readonly fetchToken: () => Promise<AccessToken>,
        private token: AccessToken,
    ) { }

    /** The current access token; throws once it has expired and could not be renewed. */
    current(): string {
        if (this.token.expiresAt <= Date.now()) {
            throw new Error("The OAuth access token has expired and could not be renewed. Check the token endpoint and client credentials, then reconnect.");
        }
        return this.token.token;
    }

    start(onRefresh: (token: string) => void): void {
        if (this.running) {
            return;
        }
        this.running = true;
        this.schedule(onRefresh, this.refreshDelay());
    }

    stop(): void {
        this.running = false;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
    }

    private refreshDelay(): number {
        const remaining = this.token.expiresAt - Date.now();
        if (remaining <= 0) {
            return 0;
        }
        // Short-lived tokens renew with room for the token request; very short ones at half their lifetime
        return Math.max(remaining / 2, Math.min(remaining * 0.8, remaining - RENEW_MARGIN_MS));
    }

    private schedule(onRefresh: (token: string) => void, delay: number): void {
        // Tokens that live longer than the timer limit are waited for in steps
        this.timer = setTimeout(() => {
            if (delay > MAX_TIMER_MS) {
                this.schedule(onRefresh, delay - MAX_TIMER_MS);
            } else {
                void this.refresh(onRefresh);
            }
        }, Math.min(delay, MAX_TIMER_MS));
        // Don't keep the extension host alive just to renew a token
        this.timer.unref?.();
    }

    private async refresh(onRefresh: (token: string) => void): Promise<void> {
        try {
            const next = await this.fetchToken();
            if (!this.running) {
                return;
            }
            onRefresh(next.token);
            this.token = next;
            if (this.refreshFailed) {
                logger.info("Renewed the Couchbase OAuth access token");
            }
            this.refreshFailed = false;
            this.schedule(onRefresh, Math.max(MIN_RETRY_MS, this.refreshDelay()));
        } catch (err) {
            if (!this.running) {
                return;
            }
            if (!this.refreshFailed) {
                logger.warn(`Could not renew the Couchbase OAuth access token, retrying: ${err instanceof Error ? err.message : err}`);
            }
            this.refreshFailed = true;
            // Retry sooner while the current token can still be replaced before it expires
            const delay = this.refreshDelay();
            this.schedule(onRefresh, delay === 0 ? MIN_RETRY_MS : Math.min(delay, MAX_RETRY_MS));
        }
    }
}

let activeSession: JwtSession | undefined;

export const getActiveJwtSession = (): JwtSession | undefined => activeSession;

/** Makes session the one renewing tokens, stopping any previous one. Pass nothing to stop renewal. */
export const setActiveJwtSession = (session?: JwtSession): void => {
    if (activeSession && activeSession !== session) {
        activeSession.stop();
    }
    activeSession = session;
};
