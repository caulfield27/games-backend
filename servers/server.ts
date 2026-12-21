import http, { IncomingMessage, ServerResponse } from "http";
import { controllers } from "../controllers/controllers";
import battleshipWs from "../webSocket/battleship-ws";
import chessWs from "../webSocket/chess-ws";
import { apiRoutes } from "../routes/routes";
import { sendResponse } from "../utils/sendResponse";

const MAX_BODY_BYTES = 16 * 1024;

const server = http.createServer(
  (req: IncomingMessage, res: ServerResponse) => {
    try {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader(
        "Access-Control-Allow-Methods",
        "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      );
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization",
      );
      res.setHeader("Access-Control-Expose-Headers", "Retry-After");

      const { method } = req;

      if (method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      const parsedUrl = new URL(req.url || "", `http://${req.headers.host}`);
      const pathname = parsedUrl.pathname;

      const route = controllers[pathname];
      const handler = route?.[method!];

      if (!handler) {
        sendResponse(
          route ? 405 : 404,
          {
            message: route ? "Invalid method for this endpoint" : "Not found",
          },
          res,
        );
        return;
      }

      if (method === "POST" || method === "PUT" || method === "PATCH") {
        const body: Buffer[] = [];
        let size = 0;
        let isTooLarge = false;
        req.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) {
            isTooLarge = true;
            return;
          }
          body.push(chunk);
        });
        req.on("end", () => {
          if (isTooLarge) {
            sendResponse(413, { message: "Слишком большой запрос" }, res);
            return;
          }

          let data: unknown;
          try {
            data = JSON.parse(Buffer.concat(body).toString("utf8"));
          } catch {
            sendResponse(400, { message: "Неверно сформирован запрос" }, res);
            return;
          }

          try {
            handler(req, res, data);
          } catch (e: any) {
            console.error(e);
            sendResponse(500, { message: "Ошибка сервера" }, res);
          }
        });
      } else {
        handler(req, res);
      }
    } catch (e) {
      console.error(e);
      sendResponse(500, { message: "Ошибка сервера" }, res);
    }
  },
);

server.on("upgrade", (req, socket, head) => {
  const { url } = req;
  if (url === apiRoutes.chess) {
    chessWs.handleUpgrade(req, socket, head, (ws) => {
      chessWs.emit("connection", ws, req);
    });
  } else if (url === apiRoutes.battleship) {
    battleshipWs.handleUpgrade(req, socket, head, (ws) => {
      battleshipWs.emit("connection", ws, req);
    });
  } else {
    socket.destroy();
  }
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log(`Сервер запущен на ${process.env.ORIGIN_URL}`);
});

export default server;
