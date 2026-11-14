const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createCatalogEventHub, createCatalogMutationNotifier, resourceForMutation } = require("../utils/catalogEvents");

test("only allowlisted public-resource mutations map to invalidation topics", () => {
  assert.equal(resourceForMutation("PUT", "/products/123"), "products");
  assert.equal(resourceForMutation("DELETE", "/retailer-contacts/123"), "retailer-contacts");
  assert.equal(resourceForMutation("GET", "/products"), null);
  assert.equal(resourceForMutation("POST", "/orders"), null);
  assert.equal(resourceForMutation("PATCH", "/payment/review"), null);
  assert.equal(resourceForMutation("DELETE", "/users/123"), null);
});

test("event stream sends resync and resource names only, and removes disconnected clients", () => {
  const hub = createCatalogEventHub({ heartbeatMs: 60_000 });
  const req = new EventEmitter();
  const res = Object.assign(new EventEmitter(), {
    headers: {}, frames: [], status(code) { this.statusCode = code; return this; },
    set(headers) { Object.assign(this.headers, headers); return this; },
    flushHeaders() {}, write(frame) { this.frames.push(frame); },
  });
  hub.connect(req, res);
  assert.equal(hub.clientCount, 1);
  assert.match(res.headers["Content-Type"], /^text\/event-stream/);
  assert.match(res.frames[0], /event: catalog\.resync/);
  assert.equal(hub.publish("products"), true);
  assert.match(res.frames[1], /id: [a-f0-9-]+:1\nevent: catalog\.changed/i);
  assert.match(res.frames[1], /"resources":\["products"\]/);
  assert.equal(res.frames[1].includes("customer"), false);
  assert.equal(hub.publish("orders"), false);
  res.emit("close");
  assert.equal(hub.clientCount, 0);
});

test("public endpoint sends resync then heartbeat comments and exposes no records", async (t) => {
  const express = require("express");
  const http = require("node:http");
  const hub = createCatalogEventHub({ heartbeatMs: 10 });
  const app = express();
  app.use("/events", require("../routes/events")(hub));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const controller = new AbortController();
  const response = await fetch(`http://127.0.0.1:${server.address().port}/events/catalog`, { signal: controller.signal });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/event-stream/);
  const reader = response.body.getReader();
  let body = "";
  while (!body.includes(": keep-alive")) body += new TextDecoder().decode((await reader.read()).value);
  assert.match(body, /event: catalog\.resync/);
  assert.match(body, /: keep-alive/);
  assert.doesNotMatch(body, /order|payment|customer|proof|email|phone/i);
  controller.abort();
  for (let attempt = 0; attempt < 20 && hub.clientCount; attempt++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(hub.clientCount, 0);
});

test("an admin-style catalog mutation reaches the public SSE subscriber through Express", async (t) => {
  const express = require("express");
  const http = require("node:http");
  const hub = createCatalogEventHub();
  const app = express();
  app.use(createCatalogMutationNotifier(hub));
  app.use("/events", require("../routes/events")(hub));
  app.post("/products", (req, res) => res.status(201).json({
    success: true,
    data: { id: "private-product-id", paymentProof: "must-not-be-broadcast" },
  }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());

  const controller = new AbortController();
  const origin = `http://127.0.0.1:${server.address().port}`;
  const stream = await fetch(`${origin}/events/catalog`, { signal: controller.signal });
  const reader = stream.body.getReader();
  let body = "";
  while (!body.includes("catalog.resync")) body += new TextDecoder().decode((await reader.read()).value);
  const mutation = await fetch(`${origin}/products`, { method: "POST" });
  assert.equal(mutation.status, 201);
  while (!body.includes("catalog.changed")) body += new TextDecoder().decode((await reader.read()).value);
  assert.match(body, /event: catalog\.changed/);
  assert.match(body, /"resources":\["products"\]/);
  assert.doesNotMatch(body, /private-product-id|paymentProof|must-not-be-broadcast/);
  controller.abort();
});

test("SSE client limit fails closed without registering another listener", () => {
  const hub = createCatalogEventHub({ maxClients: 0 });
  const res = { status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
  hub.connect(new EventEmitter(), res);
  assert.equal(res.statusCode, 503);
  assert.equal(hub.clientCount, 0);
});

test("only successful JSON catalog mutations publish, and response data is never broadcast", async () => {
  const hub = createCatalogEventHub();
  const makeResponse = (statusCode) => ({ statusCode, json(body) { this.body = body; return this; } });
  const originalPublish = hub.publish;
  const published = [];
  hub.publish = (topic) => { published.push(topic); return originalPublish(topic); };
  const res = makeResponse(200);
  createCatalogMutationNotifier(hub)({ method: "PUT", path: "/products/secret-id" }, res, () => {});
  const privatePayload = { data: { _id: "secret-id", paymentProof: "must-not-escape" } };
  res.json(privatePayload);
  assert.deepEqual(published, ["products"]);
  assert.deepEqual(res.body, privatePayload);

  const rejected = makeResponse(409);
  createCatalogMutationNotifier(hub)({ method: "POST", path: "/products" }, rejected, () => {});
  rejected.json({ success: false });
  const orderResponse = makeResponse(200);
  createCatalogMutationNotifier(hub)({ method: "POST", path: "/orders" }, orderResponse, () => {});
  orderResponse.json({ success: true });
  assert.deepEqual(published, ["products"]);
});
