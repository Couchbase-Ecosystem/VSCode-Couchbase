import { BucketNode } from "./BucketNode";
import { getActiveConnection } from "../util/connections";

// Keep the native SDK out of unit tests
jest.mock("couchbase", () => ({}));
jest.mock("../util/connections", () => ({ getActiveConnection: jest.fn() }));

const mockedGetActiveConnection = getActiveConnection as jest.Mock;

// A user without permission to list a bucket's collections (for example only data_reader and query roles)
const forbidden = () => Object.assign(new Error("internal server failure"), {
    context: {
        response_code: 403,
        response_body: '{"message":"Forbidden. User needs the following permissions","permissions":["cluster.collection[jwt-test:.:.].collections!read"]}',
    },
});

const connect = (authType: string | undefined, getAllScopes: jest.Mock) =>
    mockedGetActiveConnection.mockReturnValue({ authType, cluster: { bucket: () => ({ collections: () => ({ getAllScopes }) }) } });

const node = () => new BucketNode({} as any, "jwt-test", true, 0, {} as any);

describe("BucketNode children", () => {
    it("tells an OAuth 2.0 (JWT) user which permission is missing instead of 'internal server failure'", async () => {
        connect("jwt", jest.fn().mockRejectedValue(forbidden()));

        await expect(node().getChildren()).rejects.toThrow(
            "Missing permission: cluster.collection[jwt-test:.:.].collections!read. Ask your Couchbase administrator for a role that includes it.");
    });

    it("keeps the existing error for password and certificate connections", async () => {
        for (const authType of [undefined, "certificate"]) {
            connect(authType, jest.fn().mockRejectedValue(forbidden()));

            const failure = node().getChildren();
            await expect(failure).rejects.toThrow("internal server failure");
            await expect(failure).rejects.not.toThrow("Missing permission");
        }
    });

    it("lists the scopes when the user may read them", async () => {
        connect("jwt", jest.fn().mockResolvedValue([{ name: "_default", collections: [] }]));

        expect(await node().getChildren()).toHaveLength(1);
    });
});
