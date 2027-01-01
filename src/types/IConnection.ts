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
import { Cluster } from "couchbase";
import { OAuthSettings } from "../util/jwtCredentials";

export type ConnectionAuthType = "password" | "certificate" | "jwt";

export interface IConnection {
  readonly url: string;
  // For certificate connections: the user the certificate maps to (its CN), for display and the connection id.
  // For OAuth 2.0 (JWT) connections: the OAuth client ID
  readonly username: string;
  readonly password?: string;
  readonly connectionIdentifier: string;
  readonly isSecure: boolean;
  // Missing on connections saved before certificate login existed, which all use a password
  readonly authType?: ConnectionAuthType;
  // PEM files, used when authType is "certificate"
  readonly certificatePath?: string;
  readonly keyPath?: string;
  // Optional CA to trust the cluster's TLS certificate (PEM), for any secure connection.
  // Without one, the cluster's certificate must be signed by a CA the system, Node.js or Capella trusts
  readonly caPath?: string;
  // Used when authType is "jwt"; the client secret is kept in the secret store like a password
  readonly oauth?: OAuthSettings;
  services?: string[];
  cluster?: Cluster;
}
