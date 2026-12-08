import { get } from "../router";
import { env } from "../core";

get("/", () => ({ app: "NomNom", status: "ok" }));
get("/health", () => ({ ok: true }));

/** Read by the app at launch. Builds older than min_version are asked to update before continuing. */
get("/app-config", () => ({
  min_version: env("MIN_APP_VERSION", "0.0.0"),
  latest_version: env("LATEST_APP_VERSION"),
  ios_store_url: env("IOS_STORE_URL", "https://apps.apple.com/app/id6819464573"),
  android_store_url: env("ANDROID_STORE_URL"),
}));
