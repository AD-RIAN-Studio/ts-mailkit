import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: {
      index: "src/index.ts",
      smtp: "src/transports/smtp/index.ts",
    },
    format: ["esm", "cjs"],
    dts: false,
    clean: true,
    sourcemap: true,
    minify: false,
    deps: {
      neverBundle: ["nodemailer"],
    },
    outExtensions: ({ format }) => ({
      js: format === "cjs" ? ".cjs" : ".js",
    }),
  },
  test: {
    environment: "node",
    include: ["test/unit/**/*.test.ts"],
    globals: true,
  },
  fmt: {},
  lint: {
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
  },
});
