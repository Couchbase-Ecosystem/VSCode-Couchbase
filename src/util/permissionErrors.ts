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

import { IConnection } from "../types/IConnection";
import { isJwtAuth } from "./connectionAuth";

/** HTTP status and body of a failed request, from an SDK error or an axios error. */
const httpFailure = (err: any): { status?: number; body?: unknown } => {
    if (err?.context?.response_code !== undefined) {
        // Couchbase SDK management and query errors (HttpErrorContext)
        return { status: err.context.response_code, body: err.context.response_body };
    }
    if (err?.response?.status !== undefined) {
        // axios errors from the extension's own REST calls
        return { status: err.response.status, body: err.response.data };
    }
    return {};
};

/** The permissions a 403 response says the user lacks, or an empty list. */
const missingPermissions = (body: unknown): string[] => {
    try {
        const parsed = typeof body === "string" ? JSON.parse(body) : body;
        const permissions = (parsed as { permissions?: unknown })?.permissions;
        return Array.isArray(permissions) ? permissions.filter((p): p is string => typeof p === "string") : [];
    } catch {
        return [];
    }
};

/**
 * A message for an error shown to the user. The SDK reports a 403 from the cluster as
 * "internal server failure"; this names the missing permission instead, as the cluster does.
 */
const describeError = (err: unknown): string => {
    const { status, body } = httpFailure(err);
    if (status === 403) {
        const permissions = missingPermissions(body);
        return permissions.length
            ? `Missing permission: ${permissions.join(", ")}. Ask your Couchbase administrator for a role that includes it.`
            : "Missing permission: the cluster refused this request (403). Ask your Couchbase administrator for the roles this needs.";
    }
    if (err instanceof Error) {
        return err.message;
    }
    return String(err);
};

/**
 * For an OAuth 2.0 (JWT) connection, the message for a 403 from the cluster: which permission the token's user lacks.
 * Undefined for any other error or connection, so password and certificate connections behave as before.
 * JWT setups typically map tokens to least-privilege users, so a missing permission is the likely cause there.
 */
export const jwtPermissionMessage = (connection: Pick<IConnection, "authType"> | undefined, err: unknown): string | undefined => {
    if (!connection || !isJwtAuth(connection) || httpFailure(err).status !== 403) {
        return undefined;
    }
    return describeError(err);
};
