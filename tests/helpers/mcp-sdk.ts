/** The MCP SDK as the server builders take it: in Node, straight from the package (the Worker loads its own module). */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

export const mcpSdk = { McpServer, StreamableHTTPServerTransport };
