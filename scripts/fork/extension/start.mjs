/**
 * Entry point of the Claude desktop extension: pick the mode, then start the server.
 *
 * Fail closed. The server runs in `cleanup` when no mode is set, so a setting that is
 * missing, blank or never filled in must not reach it as "no mode". Only an exact "true"
 * allows changes, and this replaces any mode the environment or config file asks for.
 */
process.env.APPLE_MAIL_MCP_MODE =
  process.env.APPLE_MAIL_CONNECTOR_ALLOW_CHANGES === "true" ? "cleanup" : "read_only";

await import("./build/index.js");
