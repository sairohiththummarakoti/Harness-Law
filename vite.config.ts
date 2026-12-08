import vinext from "vinext";
import { defineConfig } from "vite";
import { configureToolEnvironment } from "./scripts/tool-environment.mjs";

const DEFAULT_D1_DATABASE_ID = "00000000-0000-4000-8000-000000000000";

const localBindingConfig = {
  main: "./worker/index.ts",
  compatibility_flags: ["nodejs_compat"],
  send_email: [{ name: "EMAIL" }],
  vars: {
    HARNESS_MAIL_MODE: process.env.HARNESS_MAIL_MODE || "local",
    ...(process.env.HARNESS_GOOGLE_CLIENT_ID ? { HARNESS_GOOGLE_CLIENT_ID: process.env.HARNESS_GOOGLE_CLIENT_ID } : {}),
    ...(process.env.FIREBASE_API_KEY ? { FIREBASE_API_KEY: process.env.FIREBASE_API_KEY } : {}),
    ...(process.env.FIREBASE_PROJECT_ID ? { FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID } : {}),
    ...(process.env.HARNESS_S3_BUCKET ? { HARNESS_S3_BUCKET: process.env.HARNESS_S3_BUCKET } : {}),
    ...(process.env.HARNESS_S3_REGION ? { HARNESS_S3_REGION: process.env.HARNESS_S3_REGION } : {}),
    ...(process.env.HARNESS_S3_ACCESS_KEY_ID ? { HARNESS_S3_ACCESS_KEY_ID: process.env.HARNESS_S3_ACCESS_KEY_ID } : {}),
    ...(process.env.HARNESS_S3_SECRET_ACCESS_KEY ? { HARNESS_S3_SECRET_ACCESS_KEY: process.env.HARNESS_S3_SECRET_ACCESS_KEY } : {}),
    ...(process.env.HARNESS_S3_SESSION_TOKEN ? { HARNESS_S3_SESSION_TOKEN: process.env.HARNESS_S3_SESSION_TOKEN } : {}),
    ...(process.env.HARNESS_TURNSTILE_SITE_KEY ? { HARNESS_TURNSTILE_SITE_KEY: process.env.HARNESS_TURNSTILE_SITE_KEY } : {}),
    ...(process.env.HARNESS_TURNSTILE_SECRET_KEY ? { HARNESS_TURNSTILE_SECRET_KEY: process.env.HARNESS_TURNSTILE_SECRET_KEY } : {}),
    ...(process.env.HARNESS_TERMS_VERSION ? { HARNESS_TERMS_VERSION: process.env.HARNESS_TERMS_VERSION } : {}),
    ...(process.env.HARNESS_PRIVACY_VERSION ? { HARNESS_PRIVACY_VERSION: process.env.HARNESS_PRIVACY_VERSION } : {}),
    ...(process.env.HARNESS_MAIL_FROM ? { HARNESS_MAIL_FROM: process.env.HARNESS_MAIL_FROM } : {}),
    ...(process.env.HARNESS_MAIL_API_URL ? { HARNESS_MAIL_API_URL: process.env.HARNESS_MAIL_API_URL } : {}),
    ...(process.env.HARNESS_MAIL_API_KEY ? { HARNESS_MAIL_API_KEY: process.env.HARNESS_MAIL_API_KEY } : {}),
    ...(process.env.HARNESS_ADMIN_OWNER_EMAIL ? { HARNESS_ADMIN_OWNER_EMAIL: process.env.HARNESS_ADMIN_OWNER_EMAIL } : {}),
    ...(process.env.OPENAI_API_KEY ? { OPENAI_API_KEY: process.env.OPENAI_API_KEY } : {}),
    ...(process.env.HARNESS_MODEL ? { HARNESS_MODEL: process.env.HARNESS_MODEL } : {}),
    ...(process.env.HARNESS_WORKER_SECRET ? { HARNESS_WORKER_SECRET: process.env.HARNESS_WORKER_SECRET } : {}),
  },
  d1_databases: [
    {
      binding: "DB",
      database_name: process.env.CLOUDFLARE_D1_DATABASE_NAME || "harnesslaw-db",
      database_id: process.env.CLOUDFLARE_D1_DATABASE_ID || DEFAULT_D1_DATABASE_ID,
      migrations_dir: "../../drizzle",
    },
  ],
  ...(process.env.CLOUDFLARE_R2_BUCKET_NAME
    ? {
        r2_buckets: [
          {
            binding: "BUCKET",
            bucket_name: process.env.CLOUDFLARE_R2_BUCKET_NAME,
          },
        ],
      }
    : {}),
};

export default defineConfig(async ({ command }) => {
  configureToolEnvironment(process.cwd());
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    plugins: [
      vinext(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        inspectorPort: false,
        config: {
          ...localBindingConfig,
          // Never package local credentials into production builds.
          ...(command === "build" ? { vars: {} } : {}),
          ...(command === "build" && process.env.CLOUDFLARE_CUSTOM_DOMAIN !== "0"
            ? {
                routes: [
                  { pattern: process.env.CLOUDFLARE_CUSTOM_DOMAIN || "harnesslaw.ai", custom_domain: true },
                  { pattern: `www.${process.env.CLOUDFLARE_CUSTOM_DOMAIN || "harnesslaw.ai"}`, custom_domain: true },
                ],
              }
            : {}),
        },
      }),
    ],
  };
});
