import { JwtSession, OAuthSettings, TokenPost, buildTokenRequest, getActiveJwtSession, parseAccessToken, requestAccessToken, setActiveJwtSession } from "./jwtCredentials";

jest.mock("../logger/logger", () => ({ logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() } }));

// An unsigned-for-test JWT: the extension only reads exp, the cluster verifies the signature
const jwt = (claims: object) =>
    [{ alg: "RS256", typ: "JWT" }, claims].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".") + ".c2lnbmF0dXJl";
const inSeconds = (seconds: number) => Math.floor(Date.now() / 1000) + seconds;

const settings: OAuthSettings = {
    tokenEndpoint: "https://tenant.example.auth0.com/oauth/token",
    clientId: "my-client",
};

const formFields = (body: string) => Object.fromEntries(new URLSearchParams(body));

describe("buildTokenRequest", () => {
    it("sends the client credentials grant with HTTP Basic client authentication by default", () => {
        const request = buildTokenRequest(settings, "s3cret");

        expect(request.url.href).toBe("https://tenant.example.auth0.com/oauth/token");
        expect(formFields(request.body)).toEqual({ grant_type: "client_credentials" });
        expect(request.headers.Authorization).toBe(`Basic ${Buffer.from("my-client:s3cret").toString("base64")}`);
        expect(request.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    });

    it("form-encodes the client ID and secret before Basic encoding them (RFC 6749 2.3.1)", () => {
        const request = buildTokenRequest({ ...settings, clientId: "id:with space" }, "p@ss:wörd&");
        const decoded = Buffer.from(request.headers.Authorization.replace("Basic ", ""), "base64").toString();

        expect(decoded).toBe("id%3Awith+space:p%40ss%3Aw%C3%B6rd%26");
    });

    it("puts the client ID and secret in the body for client_secret_post, without an Authorization header", () => {
        const request = buildTokenRequest({ ...settings, clientAuthMethod: "client_secret_post" }, "s3cret&x=1");

        expect(request.headers.Authorization).toBeUndefined();
        expect(formFields(request.body)).toEqual({ grant_type: "client_credentials", client_id: "my-client", client_secret: "s3cret&x=1" });
    });

    it("adds scopes and the audience when set", () => {
        const request = buildTokenRequest({ ...settings, scope: " read write ", targetParameter: "audience", targetValue: "https://couchbase.example/api" }, "s");

        expect(formFields(request.body)).toEqual({
            grant_type: "client_credentials",
            scope: "read write",
            audience: "https://couchbase.example/api",
        });
    });

    it("accepts an absolute resource URI and rejects one with a fragment", () => {
        expect(formFields(buildTokenRequest({ ...settings, targetParameter: "resource", targetValue: "urn:couchbase:cluster" }, "s").body).resource)
            .toBe("urn:couchbase:cluster");
        expect(() => buildTokenRequest({ ...settings, targetParameter: "resource", targetValue: "https://cb.example/#x" }, "s"))
            .toThrow("absolute resource URI without a fragment");
        expect(() => buildTokenRequest({ ...settings, targetParameter: "resource", targetValue: "not a uri" }, "s"))
            .toThrow("absolute resource URI");
    });

    it("requires a value for the chosen target parameter", () => {
        expect(() => buildTokenRequest({ ...settings, targetParameter: "audience", targetValue: " " }, "s")).toThrow("Enter the OAuth audience value.");
    });

    for (const [tokenEndpoint, problem] of [
        ["http://tenant.example.com/oauth/token", "plain HTTP"],
        ["https://user:pw@tenant.example.com/oauth/token", "embedded credentials"],
        ["https://tenant.example.com/oauth/token#frag", "a fragment"],
        ["tenant.example.com/oauth/token", "no scheme"],
        ["", "an empty value"],
    ]) {
        it(`rejects a token endpoint with ${problem}`, () => {
            expect(() => buildTokenRequest({ ...settings, tokenEndpoint }, "s")).toThrow(/HTTPS OAuth token endpoint/);
        });
    }

    it("requires the client ID and secret", () => {
        expect(() => buildTokenRequest({ ...settings, clientId: " " }, "s")).toThrow("Enter the OAuth client ID and client secret.");
        expect(() => buildTokenRequest(settings, "")).toThrow("Enter the OAuth client ID and client secret.");
    });
});

describe("parseAccessToken", () => {
    it("reads the expiry from the exp claim", () => {
        const exp = inSeconds(3600);
        expect(parseAccessToken(jwt({ sub: "my-client@clients", exp }))).toEqual({ token: jwt({ sub: "my-client@clients", exp }), expiresAt: exp * 1000 });
    });

    for (const [name, value] of [
        ["an opaque token", "opaque-access-token"],
        ["a token without exp", jwt({ sub: "x" })],
        ["a token with a string exp", jwt({ exp: "soon" })],
        ["a token with an empty signature", jwt({ exp: inSeconds(60) }).replace(/\.[^.]+$/, ".")],
        ["a non-string", 42],
    ] as const) {
        it(`rejects ${name}`, () => {
            expect(() => parseAccessToken(value)).toThrow("Expected a signed JWT access token with an expiration (exp) claim.");
        });
    }

    it("rejects a token that has already expired", () => {
        expect(() => parseAccessToken(jwt({ exp: inSeconds(-5) }))).toThrow("already expired");
    });
});

describe("requestAccessToken", () => {
    const respond = (status: number, body: unknown): TokenPost => async () => ({ status, body: typeof body === "string" ? body : JSON.stringify(body) });

    it("returns the access token from a successful response", async () => {
        const token = jwt({ exp: inSeconds(600) });
        const post = jest.fn(respond(200, { access_token: token, token_type: "Bearer", expires_in: 600 }));

        await expect(requestAccessToken(settings, "s3cret", post)).resolves.toEqual(expect.objectContaining({ token }));
        expect(post).toHaveBeenCalledWith(expect.objectContaining({ body: "grant_type=client_credentials" }));
    });

    it("shows the provider's error code, which helps fix the client setup", async () => {
        await expect(requestAccessToken(settings, "s3cret", respond(401, { error: "access_denied", error_description: "Unauthorized" })))
            .rejects.toThrow("returned HTTP 401 (access_denied: Unauthorized)");
    });

    it("reports a response without an access token", async () => {
        await expect(requestAccessToken(settings, "s3cret", respond(200, { token_type: "Bearer" }))).rejects.toThrow("did not contain an access token");
        await expect(requestAccessToken(settings, "s3cret", respond(200, "<html>"))).rejects.toThrow("did not contain an access token");
    });

    it("reports an unreachable endpoint without the secret in the message", async () => {
        const failure = requestAccessToken(settings, "s3cret", async () => { throw new Error("getaddrinfo ENOTFOUND"); });

        await expect(failure).rejects.toThrow("Could not reach the OAuth token endpoint https://tenant.example.auth0.com");
        await expect(failure).rejects.not.toThrow("s3cret");
    });
});

describe("JwtSession", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    const tokenFor = (secondsLeft: number) => ({ token: `token-${secondsLeft}`, expiresAt: Date.now() + secondsLeft * 1000 });

    it("renews the token after 80% of its lifetime and hands it to the connection", async () => {
        const next = tokenFor(3600);
        const fetchToken = jest.fn().mockResolvedValue(next);
        const onRefresh = jest.fn();
        const session = new JwtSession("jwt:c@couchbases://h", fetchToken, tokenFor(1000));
        session.start(onRefresh);

        await jest.advanceTimersByTimeAsync(799_000);
        expect(fetchToken).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1_000);

        expect(fetchToken).toHaveBeenCalledTimes(1);
        expect(onRefresh).toHaveBeenCalledWith(next.token);
        expect(session.current()).toBe(next.token);
        session.stop();
    });

    it("keeps the current token and retries sooner when renewal fails", async () => {
        const fetchToken = jest.fn().mockRejectedValueOnce(new Error("503")).mockResolvedValue(tokenFor(1000));
        const onRefresh = jest.fn();
        const session = new JwtSession("id", fetchToken, tokenFor(1000));
        session.start(onRefresh);

        await jest.advanceTimersByTimeAsync(800_000);
        expect(onRefresh).not.toHaveBeenCalled();
        expect(session.current()).toBe("token-1000");

        // Retries within 15 seconds while the old token (200 s left) is still valid
        await jest.advanceTimersByTimeAsync(15_000);
        expect(fetchToken).toHaveBeenCalledTimes(2);
        expect(onRefresh).toHaveBeenCalledTimes(1);
        session.stop();
    });

    // A token request can take up to 15 seconds; renewing at 80% of a short lifetime would leave less than that
    for (const [lifetime, renewAt] of [
        [120, 90],  // 30 seconds before expiry, sooner than 80% (96 s)
        [300, 240], // 80%, which already leaves a minute
        [30, 15],   // too short for a 30-second margin: half its lifetime
    ]) {
        it(`renews a ${lifetime}-second token after ${renewAt} seconds`, async () => {
            const fetchToken = jest.fn().mockResolvedValue(tokenFor(3600));
            const session = new JwtSession("id", fetchToken, tokenFor(lifetime));
            session.start(jest.fn());

            await jest.advanceTimersByTimeAsync(renewAt * 1000 - 1);
            expect(fetchToken).not.toHaveBeenCalled();
            await jest.advanceTimersByTimeAsync(1);
            expect(fetchToken).toHaveBeenCalledTimes(1);
            session.stop();
        });
    }

    it("waits for a token that lives longer than the timer limit (about 24.8 days) instead of renewing at once", async () => {
        const day = 24 * 60 * 60 * 1000;
        const fetchToken = jest.fn().mockResolvedValue(tokenFor(3600));
        const session = new JwtSession("id", fetchToken, tokenFor(60 * 24 * 60 * 60));
        session.start(jest.fn());

        await jest.advanceTimersByTimeAsync(1_000);
        expect(fetchToken).not.toHaveBeenCalled();
        // 80% of 60 days
        await jest.advanceTimersByTimeAsync(48 * day - 1_001);
        expect(fetchToken).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(fetchToken).toHaveBeenCalledTimes(1);
        session.stop();
    });

    it("stops renewing once stopped, even if a request was in flight", async () => {
        let resolve: (value: unknown) => void = () => undefined;
        const fetchToken = jest.fn(() => new Promise((r) => { resolve = r; })) as any;
        const onRefresh = jest.fn();
        const session = new JwtSession("id", fetchToken, tokenFor(10));
        session.start(onRefresh);

        await jest.advanceTimersByTimeAsync(8_000);
        session.stop();
        resolve(tokenFor(1000));
        await jest.advanceTimersByTimeAsync(60_000);

        expect(onRefresh).not.toHaveBeenCalled();
        expect(fetchToken).toHaveBeenCalledTimes(1);
    });

    it("refuses an expired token instead of sending it", async () => {
        const session = new JwtSession("id", jest.fn().mockRejectedValue(new Error("down")), tokenFor(5));
        jest.advanceTimersByTime(6_000);

        expect(() => session.current()).toThrow("has expired and could not be renewed");
    });

    it("keeps only one active session", () => {
        const first = new JwtSession("a", jest.fn(), tokenFor(100));
        const second = new JwtSession("b", jest.fn(), tokenFor(100));
        const stopFirst = jest.spyOn(first, "stop");

        setActiveJwtSession(first);
        setActiveJwtSession(second);
        expect(stopFirst).toHaveBeenCalled();
        expect(getActiveJwtSession()).toBe(second);

        setActiveJwtSession();
        expect(getActiveJwtSession()).toBeUndefined();
    });
});
