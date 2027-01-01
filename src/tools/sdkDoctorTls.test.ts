// SDK Doctor skips verifying the cluster's certificate unless it gets --tls-ca, so it always gets one over TLS
import * as fs from "fs";
import { SdkDoctorRunner, getSdkDoctorTlsArgs } from "./SDKDocterRunner";
import { CAPELLA_ROOT_CA } from "../util/connectionAuth";

jest.mock("../util/DependencyDownloaderUtils/CBTool", () => ({ CBTools: { getTool: jest.fn() }, ToolStatus: {}, Type: {} }));

describe("getSdkDoctorTlsArgs", () => {
    it("passes the connection's CA", () => {
        const { args } = getSdkDoctorTlsArgs(true, "/certs/cluster-ca.pem");
        expect(args).toEqual(["--tls-ca", "/certs/cluster-ca.pem"]);
    });

    it("without a CA, passes a temporary file of the CAs the SDK trusts, and removes it afterwards", () => {
        const { args, cleanup } = getSdkDoctorTlsArgs(true);
        expect(args[0]).toBe("--tls-ca");
        const bundle = fs.readFileSync(args[1], "utf8");
        expect(bundle).toContain(CAPELLA_ROOT_CA.trim());
        expect(bundle.match(/BEGIN CERTIFICATE/g)!.length).toBeGreaterThan(100);
        cleanup();
        expect(fs.existsSync(args[1])).toBe(false);
    });

    it("adds nothing without TLS", () => {
        expect(getSdkDoctorTlsArgs(false, "/certs/cluster-ca.pem").args).toEqual([]);
    });
});

describe("SdkDoctorRunner.withBucket", () => {
    it("puts the bucket after the hosts and before the options", () => {
        expect(SdkDoctorRunner.withBucket("couchbases://localhost", "travel-sample")).toBe("couchbases://localhost/travel-sample");
        expect(SdkDoctorRunner.withBucket("couchbases://n1.example.com:11207,n2.example.com:11207?enable_dns_srv=false", "travel-sample"))
            .toBe("couchbases://n1.example.com:11207,n2.example.com:11207/travel-sample?enable_dns_srv=false");
    });
});
