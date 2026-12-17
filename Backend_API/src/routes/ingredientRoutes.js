const express = require("express");
const router = express.Router();

const {
  getIngredients,
  createIngredient,
  receiveStock,
  getReceipts,
  removeIngredient,
} = require("../controllers/ingredientController");
const { requireStaff } = require('../middleware/auth.middleware');

router.use(requireStaff);
router.get("/", getIngredients);
router.post("/", createIngredient);
router.get("/receipts", getReceipts);
router.post("/:id/receipts", receiveStock);
router.delete("/:id", removeIngredient);

module.exports = router;
