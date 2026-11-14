const PUBLIC_CATALOG_RESOURCES = new Set([
  "categories",
  "subCategories",
  "brands",
  "products",
  "posters",
  "stories",
  "collections",
  "store-settings",
  "retailer-contacts",
  "support-content",
]);
const INSTANCE_ID = require("node:crypto").randomUUID();

function resourceForMutation(method, path) {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(String(method).toUpperCase())) return null;
  const resource = String(path || "").split("?")[0].split("/").filter(Boolean)[0];
  return PUBLIC_CATALOG_RESOURCES.has(resource) ? resource : null;
}

function createCatalogEventHub({ maxClients = 100, heartbeatMs = 25_000 } = {}) {
  const clients = new Set();
  let eventId = 0;

  function publish(resource) {
    if (!PUBLIC_CATALOG_RESOURCES.has(resource)) return false;
    eventId += 1;
    const frame = `id: ${INSTANCE_ID}:${eventId}\nevent: catalog.changed\ndata: ${JSON.stringify({ resources: [resource] })}\n\n`;
    for (const client of clients) {
      if (!client.destroyed && !client.writableEnded) client.write(frame);
    }
    return true;
  }

  function connect(req, res) {
    if (clients.size >= maxClients) {
      res.status(503).json({ success: false, message: "Catalog updates are temporarily at capacity." });
      return () => {};
    }

    res.status(200);
    res.set({
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();
    clients.add(res);
    res.write(`event: catalog.resync\ndata: {}\n\n`);
    const heartbeat = setInterval(() => {
      if (!res.destroyed && !res.writableEnded) res.write(": keep-alive\n\n");
    }, heartbeatMs);
    heartbeat.unref?.();

    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      clients.delete(res);
    };
    req.on("aborted", cleanup);
    res.on("close", cleanup);
    return cleanup;
  }

  return { publish, connect, get clientCount() { return clients.size; } };
}

function createCatalogMutationNotifier(hub) {
  return function catalogMutationNotifier(req, res, next) {
    const resource = resourceForMutation(req.method, req.path);
    if (!resource) return next();
    const sendJson = res.json.bind(res);
    res.json = (body) => {
      const result = sendJson(body);
      if (res.statusCode >= 200 && res.statusCode < 300) hub.publish(resource);
      return result;
    };
    return next();
  };
}

module.exports = { PUBLIC_CATALOG_RESOURCES, resourceForMutation, createCatalogEventHub, createCatalogMutationNotifier };
