const path = require("path");

module.exports = {
  entry: "./src/index.tsx",
  resolve: { extensions: [".tsx", ".ts", ".js"], modules: [path.resolve(__dirname, "src"), "node_modules"] },
  module: { rules: [{ test: /\.tsx?$/, exclude: /node_modules/, use: "babel-loader" }] },
};
