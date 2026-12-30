// DNS SRV answers are not authenticated: a spoofed answer must not send the extension to another domain
import * as dns from "dns";
import { UntrustedSrvRecordError, getAllowedSrvDomain, getServerURL } from "./NSLookup";

jest.mock("dns", () => ({ resolveSrv: jest.fn() }));

const resolveSrv = dns.resolveSrv as unknown as jest.Mock;

// The DNS answer for the next lookups: server names, or a DNS error code
const answer = (servers: string[] | string) => {
    resolveSrv.mockImplementation((_name: string, callback: (err: Error | null, records?: dns.SrvRecord[]) => void) => {
        if (typeof servers === "string") {
            callback(Object.assign(new Error(servers), { code: servers }));
        } else {
            callback(null, servers.map((name) => ({ name, port: 11207, priority: 0, weight: 0 })));
        }
    });
};

beforeEach(() => resolveSrv.mockReset());

describe("getAllowedSrvDomain", () => {
    it("allows anywhere under cloud.couchbase.com for Capella", () => {
        expect(getAllowedSrvDomain("cb.abcd1234.cloud.couchbase.com")).toBe("cloud.couchbase.com");
        expect(getAllowedSrvDomain("CB.ABCD1234.Cloud.Couchbase.Com.")).toBe("cloud.couchbase.com");
    });

    it("allows the parent domain of other hosts, or the host itself when it has two labels", () => {
        expect(getAllowedSrvDomain("cluster.example.com")).toBe("example.com");
        expect(getAllowedSrvDomain("db.eu.example.com")).toBe("eu.example.com");
        expect(getAllowedSrvDomain("example.com")).toBe("example.com");
    });
});

describe("getServerURL", () => {
    it("returns the servers of a Capella SRV answer", async () => {
        answer(["svc-dqis-node-001.abcd1234.cloud.couchbase.com.", "svc-dqis-node-002.abcd1234.cloud.couchbase.com."]);
        await expect(getServerURL("couchbases://cb.abcd1234.cloud.couchbase.com")).resolves.toEqual([
            "svc-dqis-node-001.abcd1234.cloud.couchbase.com",
            "svc-dqis-node-002.abcd1234.cloud.couchbase.com",
        ]);
        expect(resolveSrv).toHaveBeenCalledWith("_couchbases._tcp.cb.abcd1234.cloud.couchbase.com", expect.any(Function));
    });

    it("refuses a Capella SRV answer that names another domain, which the attacker can have a valid certificate for", async () => {
        answer(["attacker.example.net."]);
        const lookup = getServerURL("couchbases://cb.abcd1234.cloud.couchbase.com");
        await expect(lookup).rejects.toBeInstanceOf(UntrustedSrvRecordError);
        await expect(lookup).rejects.toThrow(/outside cloud\.couchbase\.com .*attacker\.example\.net.*did not connect or send your credentials/);
    });

    it("refuses look-alike names that only resemble the allowed domain", async () => {
        for (const server of ["cloud.couchbase.com.attacker.net", "attacker-cloud.couchbase.com", "evilcloud.couchbase.com"]) {
            answer([server]);
            await expect(getServerURL("couchbases://cb.abcd1234.cloud.couchbase.com")).rejects.toBeInstanceOf(UntrustedSrvRecordError);
        }
    });

    it("refuses the whole answer when any server is outside the domain", async () => {
        answer(["svc-dqis-node-001.abcd1234.cloud.couchbase.com.", "attacker.example.net."]);
        await expect(getServerURL("couchbases://cb.abcd1234.cloud.couchbase.com")).rejects.toThrow(/attacker\.example\.net/);
    });

    it("accepts servers in the parent domain of a self-managed cluster, and refuses others", async () => {
        answer(["node1.example.com.", "node2.dc2.example.com."]);
        await expect(getServerURL("couchbases://cluster.example.com")).resolves.toEqual(["node1.example.com", "node2.dc2.example.com"]);

        answer(["node1.example.net."]);
        await expect(getServerURL("couchbases://cluster.example.com")).rejects.toBeInstanceOf(UntrustedSrvRecordError);
    });

    it("uses the host itself when it has no SRV records", async () => {
        answer("ENOTFOUND");
        await expect(getServerURL("couchbases://cluster.example.com")).resolves.toEqual(["cluster.example.com"]);
    });

    it("does not look up SRV records for an IP address", async () => {
        await expect(getServerURL("couchbases://127.0.0.1")).resolves.toEqual(["127.0.0.1"]);
        expect(resolveSrv).not.toHaveBeenCalled();
    });
});
