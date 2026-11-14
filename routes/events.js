const express = require("express");

function createEventsRouter(hub) {
  const router = express.Router();
  router.get("/catalog", (req, res) => hub.connect(req, res));
  return router;
}

module.exports = createEventsRouter;
