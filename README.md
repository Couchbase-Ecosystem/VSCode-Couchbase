# VSCode-Couchbase README

Welcome to the official Visual Studio Code extension for Couchbase!

This extension is designed to provide a seamless experience for Couchbase Server users who want to work within the popular Visual Studio Code editor. 

# Requirements
Most of the requirements are taken care in the build. For Linux users glibc >= 2.31 is required as part of kernel.


# Quick Tour

### Add Cluster Connection
To connect to a Couchbase Cluster, follow these steps:
1. Click on the "Add" icon.
2. Complete all the required fields with the necessary details.
3. Check "Use Secure Connection" if you are connecting to Capella.
4. Finally, click on the "Connect" button to establish a connection to the cluster.

![Add Connection to Cluster](https://raw.githubusercontent.com/Couchbase-Ecosystem/VSCode-Couchbase/refs/heads/main/gifs/AddConnection.gif)

#### Secure connections and the cluster's certificate
With **Use Secure Connection**, the extension verifies the cluster's TLS certificate before it sends your password, as do Data Import and Export, the migrations, Couchbase Shell, the MCP server and SDK Doctor. Capella clusters and clusters with a publicly trusted certificate need nothing more.

If the cluster uses a self-signed certificate (Couchbase Server's default) or one from a private CA, set **CA certificate** to the PEM file of the CA that signed it. You can download it from the Couchbase Web Console under **Security > Certificates > Trusted Root Certificates**. Without it, the connection fails with an error that says the certificate is not trusted. For a saved connection, choose **Choose CA Certificate...** in that error, or add the connection again with the same user and server and a CA certificate, then choose **Update and Connect**.

#### Connect with OAuth 2.0 (JWT)
Couchbase Server 8.5 and later can accept JSON Web Tokens (JWTs) from an identity provider instead of a password. To use one, select **OAuth 2.0 (JWT)** under **Authentication** and enter:
- **Token endpoint**: the identity provider's HTTPS token endpoint (`token_endpoint` in its OpenID Connect discovery document; for Auth0, `https://<tenant-domain>/oauth/token`).
- **Client ID** and **Client secret** of an application that can use the client credentials grant. The secret is kept in VS Code's secret storage.
- **CA certificate** (optional): the PEM file of the CA that signed the cluster's certificate, if it isn't publicly trusted.

Under **OAuth request options**, choose how the client authenticates (`client_secret_basic` or `client_secret_post`), add any scopes your provider requires, and set **Target parameter** to `audience` or `resource` if it needs one. With Auth0, choose `audience` and enter the API identifier.

The extension gets an access token when it connects and renews it on the live connection before it expires. OAuth connections always use TLS (`couchbases://`); use a host name covered by the cluster's certificate. **Test Connection** checks each step: the token, the cluster connection, and the user and roles the cluster maps the token to.

On the cluster, register the token issuer under **Security > JWT** (or `/settings/jwt`) with the token's exact `iss`, its audience and signing keys, then give the token's subject roles: create an external user named after the `sub` claim, or turn on JIT provisioning with role mapping rules. A token whose subject has no roles still signs in, but every operation is refused. See [JWT authentication](https://docs.couchbase.com/server/current/manage/manage-security/manage-jwt.html) in the Couchbase Server docs.

Data Import, Data Export, the MongoDB, DynamoDB and Hugging Face migrations, Couchbase Shell and the MCP server can't use an OAuth access token yet. Use a username and password connection for them.

### Connect, Disconnect or Delete a Cluster Connection
Right-click on the connection to open the context menu. From the context menu, you will be able to choose between options to Connect, Disconnect or Delete the Cluster.

![Connect/Disconnect to Cluster](https://raw.githubusercontent.com/Couchbase-Ecosystem/VSCode-Couchbase/refs/heads/main/gifs/Connection.gif)

### Interact with Buckets and Scopes
Click on the bucket to see the list of Scopes associated with that bucket. Open the context menu on bucket to undertake actions such as creating a new Scope, refreshing existing Scopes, or obtaining administrative information about the Bucket.

![Interact with Buckets and Scopes](https://raw.githubusercontent.com/Couchbase-Ecosystem/VSCode-Couchbase/refs/heads/main/gifs/InteractWithBuckets.gif)

### Interact with Collections and Indexes
Click on Scope to list Collections and Indexes. Open context menu on Collection directory to create a new Collection or to refresh Collections.

![Interact with Collections and Indexes](https://raw.githubusercontent.com/Couchbase-Ecosystem/VSCode-Couchbase/refs/heads/main/gifs/InteractWithCollectionIndexes.gif)


### Interact with Documents
1. Click on the desired Collection to list all the documents that have been stored within it.
2. To open a specific document, click on it to view its details and make any necessary changes.
3. If you need to create a new document or search for an existing one, you can open the context menu by right-clicking on the Collection directory.
4. Once you have made any necessary changes to a document, you can save it using the "Ctrl + S" or "Cmd + S" shortcut keys.

![Interact with Documents](https://raw.githubusercontent.com/Couchbase-Ecosystem/VSCode-Couchbase/refs/heads/main/gifs/InteractWithDocuments.gif)

### Couchbase Assistant
1. Open the Couchbase Assistant panel in the Couchbase sidebar. No sign-in is needed; accept the terms on first use.
2. Ask about Couchbase, SDK code or SQL++ queries.
3. When connected to a cluster, it uses the names and schema of your collections to give more specific answers.
4. Send suggested queries to the workbench, and rate answers to help improve it.

### Open SQL++ Notebook
1. Simply right-click on the Cluster and select the "New SQL++ Notebook" option from the context menu.
2. Once you have opened the notebook, you will be presented with a powerful text editor that allows you to craft your SQL++ queries with ease.
3. And once you have completed your work, you can save the notebook to your local machine for future reference.

![Open SQL++ Notebook](https://raw.githubusercontent.com/Couchbase-Ecosystem/VSCode-Couchbase/refs/heads/main/gifs/QueryNotebook.gif)

### SQL++ Workbench
1. Fully functional workbench to run SQL++ query and see result in Tabular, JSON and Explain Plan format.
2. Query History to see last executed query.
3. Favourite your query and set Query context.

![Use Query Inside Plugin](https://raw.githubusercontent.com/Couchbase-Ecosystem/VSCode-Couchbase/refs/heads/main/gifs/workbench.gif)

### Data Export, Import, DDL Export and MongoDB Data Migrator Tools
1. Use Data Export to export particular bucket, scope or collections in your choice of format
2. Use Data Import to import data in your required bucket.
3. Use DDL export to export all bucket and indexes details as Query and run those queries to create a replica
4. Complete bucket cloning is now possible, right from the VSCode. Just do DDL Export and Data Export of the particular bucket. Then run the DDL Export queries for the target bucket and then Data Import to send all data in the newer bucket.
5. Use <a href="https://www.couchbase.com/blog/migrate-from-mongodb-to-couchbase/">MongoDB Migrator Tool</a> to migrate data from MongoDB to Couchbase including indexes

![Interact with various Couchbase tools](https://raw.githubusercontent.com/Couchbase-Ecosystem/VSCode-Couchbase/refs/heads/main/gifs/DataTools.gif)

<br>

![MongoDB To Couchbase Data Migrator](https://raw.githubusercontent.com/Couchbase-Ecosystem/VSCode-Couchbase/refs/heads/main/gifs/MdbDataMigrator.gif))

### MCP Server (Model Context Protocol)
The extension includes a built-in MCP server that lets AI assistants (GitHub Copilot, Claude, etc.) interact with your Couchbase cluster directly from VS Code.

1. Connect to a Couchbase cluster — the extension will prompt you to start the MCP server (configurable via `couchbase.mcp.server`).
2. Alternatively, run **Couchbase: Start MCP Server** from the Command Palette.
3. Once running, your AI assistant can browse buckets, scopes, and collections, run SQL++ queries, manage documents, scopes, collections and indexes, and analyse query performance through natural language.
4. Use **Couchbase: Get MCP Server Config** to view the server configuration for use in other IDEs.

For everything the server itself can do, see the [Couchbase MCP Server documentation](https://docs.couchbase.com/mcp-server/get-started/overview.html) and the [mcp-server-couchbase repository](https://github.com/couchbase/mcp-server-couchbase). The extension's own integration - settings, environment variables and commands - is documented in [MCP_INTEGRATION.md](MCP_INTEGRATION.md).

#### MCP server logs

The server logs to its process output by default. For product support, add `file` to `couchbase.mcp.logSinks` and raise `couchbase.mcp.logLevel` to `debug` — the server then writes one rotating file per level (`mcp_server.info.log`, `mcp_server.error.log`, ...) plus an `mcp_server_config.log.json` snapshot of its resolved configuration. Rotation size and how many backups are kept can be set globally or per level via the `couchbase.mcp.logRotationMaxSizeMB*` and `couchbase.mcp.logRetentionBackupCount*` settings.

Files go to an `mcp-logs` folder inside the extension's storage unless `couchbase.mcp.logFile` names a path. Run **Couchbase: Open MCP Server Logs Folder** to reveal them.

For what each level contains and how rotation and retention behave, see the [logging documentation](https://docs.couchbase.com/mcp-server/configuration/logging.html).

![Model Context Protocol in VS Code](https://raw.githubusercontent.com/Couchbase-Ecosystem/VSCode-Couchbase/refs/heads/main/gifs/mcp.gif))


## License
Apache Software License Version 2.  See individual files for details.

---

## 📢 Support Policy

We truly appreciate your interest in this project!  
This project is **community-maintained**, which means it's **not officially supported** by our support team.

If you need help, have found a bug, or want to contribute improvements, the best place to do that is right here — by [opening a GitHub issue](https://github.com/Couchbase-Ecosystem/VSCode-Couchbase/issues).  
Our support portal is unable to assist with requests related to this project, so we kindly ask that all inquiries stay within GitHub.

Your collaboration helps us all move forward together — thank you!
