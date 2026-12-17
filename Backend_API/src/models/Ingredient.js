const mongoose = require("mongoose");

const ingredientSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      unique: true,
    },
    quantity: {
      type: Number,
      required: true,
      default: 0,
    },
    reserved: { type: Number, default: 0 },
    archivedAt: Date,
    unit: {
      type: String,
      required: true,
      default: "kg",
    },
    minStock: {
      type: Number,
      default: 10,
    },
    price: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Ingredient", ingredientSchema);
