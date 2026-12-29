// Guards against turning certificate verification off again (RCA-011 / DA-2644)
import * as fs from "fs";
import * as path from "path";

const sourceRoot = path.join(__dirname, "..");

const sourceFiles = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            return entry.name === "node_modules" || entry.name === "testFixtures" ? [] : sourceFiles(full);
        }
        return /\.(ts|tsx|js)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name) ? [full] : [];
    });

describe("no TLS verification bypass in the extension's source", () => {
    const files = sourceFiles(sourceRoot);

    it("finds the source files", () => {
        expect(files.length).toBeGreaterThan(50);
    });

    const forbidden: [string, RegExp][] = [
        ["NODE_TLS_REJECT_UNAUTHORIZED assignments", /NODE_TLS_REJECT_UNAUTHORIZED\s*=(?!=)/],
        ["rejectUnauthorized: false", /rejectUnauthorized\s*:\s*false/],
        ["--no-ssl-verify / --cb-no-ssl-verify", /no-ssl-verify/],
    ];
    for (const [label, pattern] of forbidden) {
        it(`has no ${label}`, () => {
            const offenders = files.filter((file) => pattern.test(fs.readFileSync(file, "utf8")))
                .map((file) => path.relative(sourceRoot, file));
            expect(offenders).toEqual([]);
        });
    }

    it("passes Couchbase Shell --disable-tls only from getShellTlsArgs, which keeps it to connections without TLS", () => {
        const offenders = files.map((file) => path.relative(sourceRoot, file))
            .filter((file) => /--disable-tls/.test(fs.readFileSync(path.join(sourceRoot, file), "utf8")))
            .filter((file) => file !== path.join("util", "connectionAuth.ts"));
        expect(offenders).toEqual([]);
    });
});
