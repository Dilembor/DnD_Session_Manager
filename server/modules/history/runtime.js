const storage = require("../../storage.ts").default;
const { createHistoryService } = require("./application/historyService");

const historyService = createHistoryService(storage);

module.exports = { historyService };
