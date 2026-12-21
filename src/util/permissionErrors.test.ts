import { jwtPermissionMessage } from "./permissionErrors";

jest.mock("couchbase", () => ({}));

// What Couchbase Node SDK 4.8 throws for a 403 from a management endpoint (seen against 8.5.1)
const sdkForbidden = (body: string) => Object.assign(new Error("internal server failure"), {
    context: {
        method: "GET",
        request_path: "/pools/default/buckets/travel/scopes",
        response_code: 403,
        response_body: body,
    },
});
const collectionsForbidden = sdkForbidden('{"message":"Forbidden. User needs the following permissions","permissions":["cluster.collection[travel:.:.].collections!read"]}');

const jwt = { authType: "jwt" as const };
const password = {};
const certificate = { authType: "certificate" as const };

describe("jwtPermissionMessage", () => {
    it("names the missing permission for a 403 on an OAuth 2.0 (JWT) connection", () => {
        expect(jwtPermissionMessage(jwt, collectionsForbidden)).toBe(
            "Missing permission: cluster.collection[travel:.:.].collections!read. Ask your Couchbase administrator for a role that includes it.");
    });

    it("leaves password and certificate connections as they were", () => {
        expect(jwtPermissionMessage(password, collectionsForbidden)).toBeUndefined();
        expect(jwtPermissionMessage(certificate, collectionsForbidden)).toBeUndefined();
        expect(jwtPermissionMessage(undefined, collectionsForbidden)).toBeUndefined();
    });

    it("leaves other errors on a JWT connection as they were", () => {
        expect(jwtPermissionMessage(jwt, Object.assign(new Error("internal server failure"), { context: { response_code: 500, response_body: "" } })))
            .toBeUndefined();
        expect(jwtPermissionMessage(jwt, new Error("timeout"))).toBeUndefined();
    });

    it("lists every missing permission", () => {
        const err = sdkForbidden('{"permissions":["cluster.bucket[a].settings!read","cluster.collection[a:.:.].collections!read"]}');

        expect(jwtPermissionMessage(jwt, err)).toContain("cluster.bucket[a].settings!read, cluster.collection[a:.:.].collections!read");
    });

    it("handles 403s from the extension's own REST calls (axios)", () => {
        const err = Object.assign(new Error("Request failed with status code 403"), {
            response: { status: 403, data: { message: "Forbidden", permissions: ["cluster.pools!read"] } },
        });

        expect(jwtPermissionMessage(jwt, err)).toBe("Missing permission: cluster.pools!read. Ask your Couchbase administrator for a role that includes it.");
    });

    it("still reports a permission problem when the 403 body names no permission", () => {
        expect(jwtPermissionMessage(jwt, sdkForbidden("not json"))).toContain("Missing permission: the cluster refused this request (403)");
    });
});
