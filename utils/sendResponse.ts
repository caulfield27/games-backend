import { IncomingMessage, ServerResponse } from "node:http";

const defaultConfig = {
  "content-type": "application/json",
};

export function sendResponse(
  status: number,
  data: unknown,
  res: ServerResponse<IncomingMessage>,
  config = defaultConfig,
) {
  res.writeHead(status, config);
  res.end(JSON.stringify(data));
}
