import { CollectionDirectory } from "./CollectionDirectory";
import { getActiveConnection } from "../util/connections";
import { Global, Memory } from "../util/util";

// Keep the native SDK out of unit tests; only the error classes are needed here
jest.mock("couchbase", () => ({
    PlanningFailureError: class PlanningFailureError extends Error {},
    ParsingFailureError: class ParsingFailureError extends Error {},
}));
jest.mock("../util/connections", () => ({ getActiveConnection: jest.fn() }));
const mockGetKVDocumentCount = jest.fn();
jest.mock("../util/apis/CouchbaseRestAPI", () => ({
    CouchbaseRestAPI: jest.fn().mockImplementation(() => ({ getKVDocumentCount: mockGetKVDocumentCount })),
}));

const mockedGetActiveConnection = getActiveConnection as jest.Mock;

// The document counts come from the stats endpoint, which needs its own permission
const forbidden = () => Object.assign(new Error("Request failed with status code 403"), {
    response: {
        status: 403,
        data: { message: "Forbidden. User needs the following permissions", permissions: ["cluster.bucket[travel-sample].stats!read"] },
    },
});

const connect = (authType: string | undefined) =>
    mockedGetActiveConnection.mockReturnValue({ authType, connectionIdentifier: "conn", services: ["kv"], cluster: {} });

const directory = () => new CollectionDirectory({} as any, "inventory", "travel-sample", [{ name: "airline" }], 0, {} as any);

beforeEach(() => {
    jest.clearAllMocks();
    Memory.setState();
    Global.setState({ get: () => undefined, update: async () => undefined, keys: () => [] } as any);
});

describe("CollectionDirectory children", () => {
    it("tells an OAuth 2.0 (JWT) user which permission the document counts need", async () => {
        connect("jwt");
        mockGetKVDocumentCount.mockRejectedValue(forbidden());

        await expect(directory().getChildren()).rejects.toThrow(
            "Missing permission: cluster.bucket[travel-sample].stats!read. Ask your Couchbase administrator for a role that includes it.");
    });

    it("keeps the existing error for password and certificate connections", async () => {
        for (const authType of [undefined, "certificate"]) {
            connect(authType);
            const error = forbidden();
            mockGetKVDocumentCount.mockRejectedValue(error);

            await expect(directory().getChildren()).rejects.toBe(error);
        }
    });

    it("lists the collections with their counts when the user may read them", async () => {
        connect("jwt");
        mockGetKVDocumentCount.mockResolvedValue(new Map([["kv_collection_item_count-travel-sample-inventory-airline", 187]]));

        expect(await directory().getChildren()).toHaveLength(1);
    });
});
