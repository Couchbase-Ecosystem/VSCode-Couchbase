# Change Log

## [v3.4.0]
- Security: verify the cluster's TLS certificate for password connections (the REST calls skipped this check) and stop turning off certificate checks for the whole Extension Host (reported externally)
- Add an optional CA certificate to password connections, for clusters with a self-signed or private-CA certificate; it is also used by Data Import and Export, the migrations, the MCP server, Couchbase Shell and SDK Doctor
- Couchbase Shell now connects over TLS for secure connections instead of turning TLS off
- Show a clear error, not a timeout, when the cluster's certificate isn't trusted

## [v3.3.0]
- Add OAuth 2.0 (JWT) login for Couchbase Server 8.5 and later: the extension gets an access token from your identity provider with the client credentials grant and renews it on the live connection
- Test Connection for OAuth connections reports the token, the connection, and the user and roles the cluster maps the token to
- Update the Couchbase Node.js SDK to 4.8.1 (JWT login needs 4.7 or later)

## [v3.2.0]
- Add client certificate login for connections (PEM certificate and key, with an optional CA to verify the cluster)
- Support certificate login in Data Import, Data Export and the MongoDB and DynamoDB migrations
- Show that the Hugging Face migration and Couchbase Shell are not available yet with certificate login
- Remove Capella iQ; Couchbase Assistant is unchanged
- Clear the login and chat history Capella iQ saved
- Fix the order of PARTITION BY and WHERE in index definitions
- Add unit tests and run them in CI

## [v3.1.0]
- Load collections 10 at a time with "Load more"
- Search collections in a scope
- Favorite collections; favorites are listed first
- Load collection schemas only when needed, for faster connections to clusters with many collections

## [v2.1.0]
- Add FTS workbench support inside extension
- Add FTS workbench json validation
- Add FTS workbench json auto complete feature
- Add FTS workbench documentation

## [v2.0.5]
- Add UI support for DynamoDB To Couchbase Data Migration

## [v2.0.4]
- Add support for N1QL (.n1ql) files in query workbench

## [v2.0.3]
- KV Range based document filter
- Named Parameters Support
- Basic Autocomplete Support

## [v2.0.1]
- Update Filter Documents and Capella iQ Bug Fixes

## [v2.0.0]
- Bump Node.js version to 20
- Add MongoDB to Couchbase data Migration tool
- Add Github Codespaces support (Changes in authentication library)
- Update Document filtering to support secondary indexes
- Updates to the cache service to handle refreshing of cache
- Add Couchbase iQ Support

## [v1.0.0]
- Add sample project workflow
- Implement React in VS code extension
- Enable plugin to use modular federation to reuse v3 react components
- Create Workbench in VS Code extention
- Create Query History to store history in Workbench
- Implement Query context in workbench
- Implement Favourite Query in workbench
- Add document filter
- Add Cluster Overview Window
- Move Indexes inside Collection Directory

## [v0.6.4]
- Create Query Notebook
- Add sql++ language in extention
- Provide an option to delete active connection
- Add support for listing indexes
- Create custom logging window for couchbase plugin
## [v0.6.3]
- Abbreviate document count
- Create new cluster connection window
- Search Document option
- Handle Document conflicts


## [v0.6.1]
- Update to Couchbase Node SDK 4
- Allowing user to create a primary index if does not exist for that particular collection to load the document
- Allow user to see Bucket administrative information
- Add ability to see document meta data

## [v0.2.0]

- Refactor connection management, fix cluster connection state & commands (#52)
- Integrate Couchbae Node SDK (#50)
- Add make command for packaging extension (#48)

## [v0.1.1]

### Changes

- Add create cluster validation errors (#44)
- Update cluster connected / not connect icons (#42)
- Remove load more command from pallete (#39)

## [v0.1.0]

- Initial release
